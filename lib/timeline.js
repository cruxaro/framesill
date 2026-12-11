export const MAX_SOURCES = 6;
export const MAX_SOURCE_BYTES = 32 * 1024 * 1024;
export const MAX_SOURCE_FRAMES = 1800;
export const MAX_OUTPUT_FRAMES = 2400;
export const MAX_SOURCE_US = 60_000_000;
export const MAX_OUTPUT_US = 120_000_000;
const MAX_CLIPS = 48;
const MAX_CAPTIONS = 120;

export class MediaError extends Error {
  constructor(message, details) {
    super(message);
    this.name = 'MediaError';
    this.details = details;
  }
}

export function requireMedia(condition, message, details) {
  if (!condition) throw new MediaError(message, details);
}

function integer(value, label) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === 'string' && /^-?\d{1,25}$/.test(value)) return BigInt(value);
  throw new MediaError(label + ' must be an integer timestamp.');
}

function scaleToUs(ticks, base) {
  const numerator = ticks * base[0] * 1_000_000n;
  const absolute = numerator < 0n ? -numerator : numerator;
  const rounded = (absolute + base[1] / 2n) / base[1];
  const signed = numerator < 0n ? -rounded : rounded;
  const value = Number(signed);
  requireMedia(Number.isSafeInteger(value), 'Presentation timestamps exceed the supported range.');
  return value;
}

export function makeLedger(stream, frames, { output = false } = {}) {
  requireMedia(typeof stream.time_base === 'string' && /^[1-9]\d{0,9}\/[1-9]\d{0,9}$/.test(stream.time_base),
    'Video has no usable stream time base.');
  const base = stream.time_base.split('/').map(BigInt);
  const maximumFrames = output ? MAX_OUTPUT_FRAMES : MAX_SOURCE_FRAMES;
  requireMedia(Array.isArray(frames) && frames.length >= 1 && frames.length <= maximumFrames,
    'Use picture with 1–' + maximumFrames + ' decoded frames.');
  const raw = frames.map((frame, ordinal) => {
    requireMedia(Number(frame.interlaced_frame ?? 0) === 0, 'Interlaced source frames are outside the supported picture format.');
    return integer(frame.pts ?? frame.best_effort_timestamp, 'Frame ' + ordinal);
  });
  const first = raw[0];
  const starts = raw.map(value => scaleToUs(value - first, base));
  requireMedia(starts[0] === 0 && starts.every((value, i) => i === 0 || value - starts[i - 1] >= 1_000),
    'Decoded presentation timestamps must increase by at least 1 ms.');
  const tail = frames.at(-1);
  let end;
  for (const candidate of [tail.duration, tail.pkt_duration]) {
    if (candidate != null && candidate !== 'N/A') {
      const frameDuration = integer(candidate, 'Final frame duration');
      if (frameDuration > 0n) {
        end = scaleToUs(raw.at(-1) - first + frameDuration, base);
        break;
      }
    }
  }
  if (end === undefined && stream.duration_ts != null && stream.start_pts != null) {
    end = scaleToUs(integer(stream.start_pts, 'Stream start') + integer(stream.duration_ts, 'Stream duration') - first, base);
  }
  const maximumTime = output ? MAX_OUTPUT_US : MAX_SOURCE_US;
  requireMedia(end !== undefined && end - starts.at(-1) >= 1_000 && end <= maximumTime,
    'Picture needs a known terminal frame duration and at most ' + maximumTime / 1_000_000 + ' seconds.');
  return {
    timeBase: stream.time_base,
    firstPTS: String(first),
    originUs: scaleToUs(first, base),
    rawPTS: raw.map(String),
    starts,
    end,
    vfr: new Set(starts.slice(1).map((value, i) => value - starts[i]).concat(end - starts.at(-1))).size > 1,
  };
}

export function boundary(asset, frame) {
  return frame === asset.ledger.starts.length ? asset.ledger.end : asset.ledger.starts[frame];
}

function timeDifference(expected, actual) {
  if (expected.ledger.starts.length !== actual.ledger.starts.length) return {
    kind: 'frame-count', expected: expected.ledger.starts.length, actual: actual.ledger.starts.length,
  };
  for (const [frame, pts] of expected.ledger.starts.entries()) {
    if (pts !== actual.ledger.starts[frame]) return { kind: 'frame-time', frame, expected: pts, actual: actual.ledger.starts[frame] };
  }
  if (expected.ledger.end !== actual.ledger.end) return { kind: 'terminal-time', expected: expected.ledger.end, actual: actual.ledger.end };
  return null;
}

export function compareEvidence(expected, actual, { comparePixels = false, compareFormat = false, compareOrigin = false } = {}) {
  const timing = timeDifference(expected, actual);
  if (timing) return timing;
  if (compareOrigin && expected.ledger.originUs !== actual.ledger.originUs) return {
    kind: 'presentation-origin', expected: expected.ledger.originUs, actual: actual.ledger.originUs,
  };
  if (compareFormat && (expected.width !== actual.width || expected.height !== actual.height)) return {
    kind: 'picture-size', expected: [expected.width, expected.height], actual: [actual.width, actual.height],
  };
  if (comparePixels) {
    for (const [frame, hash] of expected.hashes.entries()) {
      if (hash !== actual.hashes[frame]) return { kind: 'decoded-frame', frame, expected: hash, actual: actual.hashes[frame] };
    }
  }
  return null;
}

function normalizeRange(value, assets) {
  const asset = assets.get(value?.asset);
  requireMedia(asset, 'Edit references an unknown source.');
  const { start, end } = value;
  requireMedia(Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end > start && end <= asset.ledger.starts.length,
    'Frame ranges must have an inclusive start and a later exclusive end within the source.');
  return { asset: asset.id, start, end };
}

export function parseEdit(raw, assets) {
  requireMedia(raw?.version === 1 && Array.isArray(raw.clips) && Array.isArray(raw.captions), 'Use version 1 Framesill edit decisions.');
  requireMedia(raw.clips.length <= MAX_CLIPS && raw.captions.length <= MAX_CAPTIONS, 'This edit exceeds the clip or caption limit.');
  const clips = raw.clips.map(clip => normalizeRange(clip, assets));
  const captions = raw.captions.map(cue => {
    const range = normalizeRange(cue, assets);
    const text = typeof cue.text === 'string' ? cue.text.trim().replace(/\r\n?/g, '\n') : '';
    requireMedia(text.length >= 1 && text.length <= 420 && !/[\x00-\x08\x0b-\x1f\x7f]/.test(text) && !/\n\s*\n/.test(text),
      'Captions must have 1–420 characters, with no control characters or blank lines.');
    return { ...range, text };
  });
  requireMedia(clips.reduce((sum, clip) => sum + clip.end - clip.start, 0) <= MAX_OUTPUT_FRAMES, 'Edit exceeds the output frame limit.');
  requireMedia(clips.reduce((sum, clip) => {
    const asset = assets.get(clip.asset);
    return sum + boundary(asset, clip.end) - boundary(asset, clip.start);
  }, 0) <= MAX_OUTPUT_US, 'Edit exceeds the 120-second output limit.');
  const shape = clips.length && assets.get(clips[0].asset);
  requireMedia(clips.every(clip => {
    const asset = assets.get(clip.asset);
    return asset.width === shape.width && asset.height === shape.height;
  }), 'Originals in the same export must have matching picture dimensions.');
  return { version: 1, clips, captions };
}

export function compose(edit, assets) {
  const starts = [];
  const hashes = [];
  const cuts = [];
  const cues = [];
  let end = 0;
  for (const [index, clip] of edit.clips.entries()) {
    const asset = assets.get(clip.asset);
    const from = boundary(asset, clip.start);
    const to = boundary(asset, clip.end);
    const offset = end;
    const outputStart = starts.length;
    for (let frame = clip.start; frame < clip.end; frame++) {
      starts.push(offset + boundary(asset, frame) - from);
      hashes.push(asset.hashes[frame]);
    }
    end += to - from;
    cuts.push({ index, asset: clip.asset, sourceStart: clip.start, sourceEnd: clip.end,
      outputStart, outputEnd: starts.length, startUs: offset, endUs: end,
      firstHash: hashes[outputStart], lastHash: hashes.at(-1) });
    for (const [captionIndex, cue] of edit.captions.entries()) {
      if (cue.asset !== clip.asset) continue;
      const first = Math.max(clip.start, cue.start);
      const last = Math.min(clip.end, cue.end);
      if (first >= last) continue;
      const startUs = offset + boundary(asset, first) - from;
      const endUs = offset + boundary(asset, last) - from;
      cues.push({ clip: index, caption: captionIndex, text: cue.text, startUs, endUs,
        startMs: Math.floor((startUs + 500) / 1000), endMs: Math.floor((endUs + 500) / 1000) });
    }
  }
  cues.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs || a.caption - b.caption || a.clip - b.clip);
  return { ledger: { starts, end }, hashes, cuts, cues };
}

function timecode(ms) {
  const part = (value, digits = 2) => String(value).padStart(digits, '0');
  return part(Math.floor(ms / 3_600_000)) + ':' + part(Math.floor(ms / 60_000) % 60) + ':' +
    part(Math.floor(ms / 1000) % 60) + '.' + part(ms % 1000, 3);
}

const escapeCue = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function writeCaptions(cues) {
  const blocks = cues.map((cue, i) => (i + 1) + '\n' + timecode(cue.startMs) + ' --> ' + timecode(cue.endMs) + '\n' + escapeCue(cue.text));
  return 'WEBVTT\n\n' + (blocks.length ? blocks.join('\n\n') + '\n' : '');
}

export function verifyCaptions(content, expected) {
  const blocks = content.slice('WEBVTT\n\n'.length).trimEnd().split('\n\n').filter(Boolean);
  requireMedia(content.startsWith('WEBVTT\n\n') && blocks.length === expected.length, 'Exported WebVTT cue count differs.');
  const toMs = ([hh, mm, ss, ms]) => ((Number(hh) * 60 + Number(mm)) * 60 + Number(ss)) * 1000 + Number(ms);
  for (const [index, block] of blocks.entries()) {
    const lines = block.split('\n');
    const time = /^(\d{2,}):(\d{2}):(\d{2})\.(\d{3}) --> (\d{2,}):(\d{2}):(\d{2})\.(\d{3})$/.exec(lines[1]);
    requireMedia(time && toMs(time.slice(1, 5)) === expected[index].startMs && toMs(time.slice(5, 9)) === expected[index].endMs &&
      lines[0] === String(index + 1) && lines.slice(2).join('\n') === escapeCue(expected[index].text), 'WebVTT differs at cue ' + (index + 1) + '.');
  }
}
