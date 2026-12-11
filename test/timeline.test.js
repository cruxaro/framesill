import test from 'node:test';
import assert from 'node:assert/strict';
import { compareEvidence, compose, makeLedger, parseEdit, verifyCaptions, writeCaptions } from '../lib/timeline.js';
import { fixtureTimes } from './fixtures.js';

const source = {
  id: 'source-1', width: 160, height: 90, ledger: { starts: fixtureTimes, end: 340_000 },
  hashes: ['7a', '7b', '7c', '7d', '7e', '7f', '70'],
};
const assets = new Map([[source.id, source]]);

test('ledger scales decoded integer PTS from source time base and accounts for its terminal span', () => {
  const result = makeLedger({ time_base: '1/90000' }, [
    { pts: 9000 }, { pts: 12003 }, { pts: 18009, pkt_duration: 3003 },
  ]);
  assert.equal(result.originUs, 100_000);
  assert.deepEqual(result.starts, [0, 33_367, 100_100]);
  assert.equal(result.end, 133_467);
  assert.equal(result.vfr, true);
  assert.throws(() => makeLedger({ time_base: '1/1000' }, [{ pts: 0 }, { pts: 0, duration: 30 }]), /must increase/);
  assert.throws(() => makeLedger({ time_base: '1/1000' }, [{ pts: 0 }]), /terminal frame duration/);
});

test('VFR cut planning preserves frame identity and exports the clipped/repeated portions of caption ranges', () => {
  const edit = parseEdit({
    version: 1,
    clips: [{ asset: source.id, start: 4, end: 7 }, { asset: source.id, start: 1, end: 3 }],
    captions: [
      { asset: source.id, start: 0, end: 6, text: 'Reused & caption' },
      { asset: source.id, start: 2, end: 5, text: 'Tagged <here>' },
    ],
  }, assets);
  const expected = compose(edit, assets);
  assert.deepEqual(expected.ledger, { starts: [0, 70_000, 100_000, 160_000, 221_000], end: 241_000 });
  assert.deepEqual(expected.hashes, ['7e', '7f', '70', '7b', '7c']);
  const vtt = writeCaptions(expected.cues);
  assert.equal(vtt, 'WEBVTT\n\n1\n00:00:00.000 --> 00:00:00.070\nTagged &lt;here&gt;\n\n2\n00:00:00.000 --> 00:00:00.100\nReused &amp; caption\n\n3\n00:00:00.160 --> 00:00:00.241\nReused &amp; caption\n\n4\n00:00:00.221 --> 00:00:00.241\nTagged &lt;here&gt;\n');
  verifyCaptions(vtt, expected.cues);
  assert.throws(() => verifyCaptions(vtt.replace('00:00:00.241', '00:00:00.242'), expected.cues), /cue 3/);
});

test('malformed edit ranges and evidence mismatches are surfaced', () => {
  assert.throws(() => parseEdit({ version: 1, clips: [{ asset: source.id, start: 3, end: 3 }], captions: [] }, assets), /exclusive end/);
  assert.throws(() => parseEdit({ version: 1, clips: [], captions: [{ asset: source.id, start: 1, end: 2, text: 'x\n\nz' }] }, assets), /blank lines/);
  assert.deepEqual(compareEvidence(source, { ...source, hashes: ['another'] }, { comparePixels: true }),
    { kind: 'decoded-frame', frame: 0, expected: '7a', actual: 'another' });
  assert.deepEqual(compareEvidence(source, { ...source, ledger: { ...source.ledger, end: 341_000 } }),
    { kind: 'terminal-time', expected: 340_000, actual: 341_000 });
});
