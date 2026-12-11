import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { compareEvidence, makeLedger, MediaError, requireMedia } from './timeline.js';

const run = promisify(execFile);
const PictureCodecs = new Set(['h264', 'hevc', 'vp8', 'vp9', 'av1', 'ffv1']);
const OutputLimit = 96 * 1024 * 1024;
const ProxyLimit = 12 * 1024 * 1024;
const io = ['-v', 'error', '-max_alloc', '268435456'];
const encoding = ['-nostdin', '-y', '-xerror', '-filter_threads', '1', '-filter_complex_threads', '1'];

export async function command(binary, args) {
  try {
    return (await run(binary, args, { timeout: 90_000, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024 })).stdout;
  } catch (error) {
    if (error.code === 'ENOENT') throw new MediaError(binary + ' is required on PATH.');
    if (error.killed || error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      throw new MediaError('Media operation exceeded its time or evidence output limit.');
    }
    const lines = String(error.stderr ?? '').trim().split('\n').slice(-3);
    throw new MediaError('FFmpeg could not complete this media operation.', { kind: 'codec', lines });
  }
}

export async function containerType(path) {
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const bytes = Buffer.alloc(12);
    const { bytesRead } = await fd.read(bytes);
    requireMedia(bytesRead >= 8, 'File is too short to be supported picture media.');
    if (bytes.readUInt32BE(0) === 0x1a45dfa3) return 'matroska';
    if (['ftyp', 'moov', 'mdat', 'wide', 'free'].includes(bytes.toString('ascii', 4, 8))) return 'mov';
    throw new MediaError('Import MP4, MOV, Matroska, or WebM video.');
  } finally {
    await fd.close();
  }
}

function inputOptions(path, demuxer) {
  const mov = demuxer === 'mov' ? ['-enable_drefs', '0'] : [];
  return ['-protocol_whitelist', 'file', '-f', demuxer, ...mov, '-threads', '1', '-i', path];
}

function pictureInput(path, demuxer) {
  return ['-noautorotate', ...inputOptions(path, demuxer)];
}

async function metadata(path, demuxer) {
  const probe = JSON.parse(await command('ffprobe', [...io, ...inputOptions(path, demuxer), '-show_streams',
    '-show_entries', 'stream=index,codec_type,codec_name,width,height,pix_fmt,field_order,sample_aspect_ratio,time_base,start_pts,duration_ts,nb_frames:stream_disposition=attached_pic:stream_side_data=rotation',
    '-of', 'json']));
  const videos = probe.streams?.filter(stream => stream.codec_type === 'video') ?? [];
  requireMedia(videos.length === 1 && !videos[0].disposition?.attached_pic, 'Input must have one video track.');
  const video = videos[0];
  requireMedia(PictureCodecs.has(video.codec_name), 'The video codec is outside the supported import formats.');
  requireMedia(video.pix_fmt === 'yuv420p' && video.width >= 2 && video.width <= 1920 && video.height >= 2 && video.height <= 1080 &&
    video.width % 2 === 0 && video.height % 2 === 0, 'Use even-size 8-bit 4:2:0 picture up to 1920 × 1080.');
  requireMedia(!video.field_order || ['progressive', 'unknown'].includes(video.field_order), 'Use progressive picture.');
  requireMedia(!video.sample_aspect_ratio || ['1:1', 'N/A', '0:1'].includes(video.sample_aspect_ratio), 'Use square-pixel picture.');
  requireMedia(!(video.side_data_list ?? []).some(item => item.rotation), 'Normalize display rotation before importing.');
  return { video, audioTracks: probe.streams.filter(stream => stream.codec_type === 'audio').length };
}

async function frameDigests(path, demuxer) {
  const raw = await command('ffmpeg', [...io, ...encoding, ...pictureInput(path, demuxer), '-map', '0:v:0', '-an',
    '-sn', '-dn', '-c:v', 'rawvideo', '-threads', '1', '-pix_fmt', 'yuv420p', '-fps_mode', 'passthrough', '-f', 'framehash', '-hash', 'SHA256', '-']);
  return raw.trim().split('\n').filter(line => line && !line.startsWith('#')).map(line => {
    const hash = line.split(',').at(-1).trim();
    requireMedia(/^[a-f0-9]{64}$/.test(hash), 'Decoded frame hash ledger is malformed.');
    return hash;
  });
}

export async function inspectPicture(path, { hashes = true, output = false } = {}) {
  const demuxer = await containerType(path);
  const { video, audioTracks } = await metadata(path, demuxer);
  const data = JSON.parse(await command('ffprobe', [...io, ...inputOptions(path, demuxer), '-select_streams', 'v:0',
    '-show_frames', '-show_entries', 'frame=pts,best_effort_timestamp,duration,pkt_duration,pix_fmt,width,height,interlaced_frame', '-of', 'json']));
  requireMedia(data.frames?.every(frame => frame.pix_fmt === video.pix_fmt && frame.width === video.width && frame.height === video.height),
    'Video changes picture dimensions or pixel format during decode.');
  const ledger = makeLedger(video, data.frames, { output });
  const result = { demuxer, codec: video.codec_name, width: video.width, height: video.height, audioTracks, ledger };
  if (hashes) {
    result.hashes = await frameDigests(path, demuxer);
    requireMedia(result.hashes.length === ledger.starts.length, 'Frame hashing and timestamp decoding returned different frame counts.');
  }
  return result;
}

export async function fileDigest(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { flags: constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK })) hash.update(chunk);
  return hash.digest('hex');
}

function lookup(values, start = 0, end = values.length) {
  if (end - start === 1) return String(values[start]);
  const pivot = Math.floor((start + end) / 2);
  return 'if(lt(N,' + pivot + '),' + lookup(values, start, pivot) + ',' + lookup(values, pivot, end) + ')';
}

function timedVideo(graph, ledger, source, output) {
  return graph + source + "settb=1/1000000,setpts='" + lookup(ledger.starts) + "'" + output + '\n';
}

async function encode(args, graph, ledger, path, { lossless, cap }) {
  requireMedia(Buffer.byteLength(graph) < 85_000, 'The edit exceeds the render timing expression limit.');
  const tail = ledger.end - ledger.starts.at(-1);
  await command('ffmpeg', [...io, ...encoding, ...args, '-filter_complex', graph, '-map', '[picture]',
    '-an', '-sn', '-dn', '-map_metadata', '-1', '-c:v', 'libx264', '-threads', '1', '-preset', 'ultrafast',
    ...(lossless ? ['-qp', '0'] : ['-crf', '27', '-profile:v', 'baseline']), '-bf', '0', '-pix_fmt', 'yuv420p',
    '-fps_mode', 'passthrough', '-enc_time_base', '1/1000000',
    '-bsf:v', "setts=duration='if(eq(N," + (ledger.starts.length - 1) + '),' + tail + ",DURATION)'",
    '-video_track_timescale', '1000000', '-movflags', '+faststart', '-fs', String(cap), '-f', 'mp4', path]);
  requireMedia((await stat(path)).size <= cap, 'Encoded picture exceeds its output byte limit.');
}

export async function makeProxy(source, asset, path) {
  const factor = Math.min(1, 480 / asset.width, 360 / asset.height);
  const scaled = size => Math.max(2, Math.floor(size * factor / 2) * 2);
  const width = scaled(asset.width);
  const height = scaled(asset.height);
  const scale = factor < 1 ? 'scale=' + width + ':' + height + ':flags=area,setsar=1,' : '';
  const graph = timedVideo('', asset.ledger, '[0:v:0]' + scale, '[picture]');
  await encode(pictureInput(source, asset.demuxer), graph, asset.ledger, path, { lossless: false, cap: ProxyLimit });
  const decoded = await inspectPicture(path, { hashes: false });
  const proxyEvidence = { width, height, ledger: { ...asset.ledger, originUs: 0 } };
  const difference = compareEvidence(proxyEvidence, decoded, { compareFormat: true, compareOrigin: true });
  requireMedia(!difference, 'Proxy timing differs from its original.', difference);
  return decoded;
}

export async function renderPicture(edit, assets, expected, path, readOriginal) {
  const used = [...new Set(edit.clips.map(clip => clip.asset))];
  const args = [];
  const filters = [];
  for (const [inputIndex, assetID] of used.entries()) {
    const asset = assets.get(assetID);
    args.push(...pictureInput(readOriginal(assetID), asset.demuxer));
    const uses = edit.clips.flatMap((clip, index) => clip.asset === assetID ? [index] : []);
    const input = '[' + inputIndex + ':v:0]';
    if (uses.length > 1) filters.push(input + 'split=' + uses.length + uses.map(i => '[source' + i + ']').join(''));
    for (const index of uses) {
      const clip = edit.clips[index];
      const source = uses.length > 1 ? '[source' + index + ']' : input;
      filters.push(source + 'trim=start_frame=' + clip.start + ':end_frame=' + clip.end + ',setpts=PTS-STARTPTS[clip' + index + ']');
    }
  }
  let base = '[clip0]';
  if (edit.clips.length > 1) {
    filters.push(edit.clips.map((_, index) => '[clip' + index + ']').join('') + 'concat=n=' + edit.clips.length + ':v=1:a=0[sequence]');
    base = '[sequence]';
  }
  await encode(args, timedVideo(filters.join(';\n') + ';\n', expected.ledger, base, '[picture]'), expected.ledger, path,
    { lossless: true, cap: OutputLimit });
  const actual = await inspectPicture(path, { output: true });
  const { width, height } = assets.get(used[0]);
  const outputEvidence = { ...expected, width, height, ledger: { ...expected.ledger, originUs: 0 } };
  const difference = compareEvidence(outputEvidence, actual, { comparePixels: true, compareFormat: true, compareOrigin: true });
  requireMedia(!difference, 'Conformed picture failed independent decoded verification.', difference);
  return actual;
}
