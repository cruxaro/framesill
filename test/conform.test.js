import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { inspectPicture } from '../lib/ffmpeg.js';
import { openWorkspace } from '../lib/workspace.js';
import { fixtureTimes, makeFixture } from './fixtures.js';

test('decoded VFR picture and WebVTT agree with known source frame and caption boundary evidence', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'framesill-conform-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const original = join(dir, 'original.mp4');
  const newer = join(dir, 'shifted.mp4');
  await makeFixture(original);
  await makeFixture(newer, fixtureTimes.map((pts, frame) => frame === 2 ? pts + 3_000 : pts));
  const expected = await inspectPicture(original);
  assert.equal(expected.ledger.end, 340_000);
  assert.equal(expected.ledger.vfr, true);
  assert.deepEqual(expected.ledger.starts, fixtureTimes);
  const workspace = join(dir, 'workspace');
  let store = await openWorkspace(workspace);
  try {
    const { id } = await store.importAsset(createReadStream(original), 'Synthetic VFR.mov');
    const proxy = await store.mediaFile('/media/' + id + '/proxy.mp4');
    const proxyEvidence = await inspectPicture(proxy.path, { hashes: false });
    assert.deepEqual(proxyEvidence.ledger.starts, fixtureTimes);
    assert.equal(proxyEvidence.ledger.originUs, 0);
    const edit = {
      version: 1,
      clips: [{ asset: id, start: 4, end: 7 }, { asset: id, start: 1, end: 3 }],
      captions: [{ asset: id, start: 0, end: 6, text: 'Mapped caption' }],
    };
    await store.setEdit(edit, store.view().revision);
    await store.unlinkSource(id);
    await assert.rejects(store.render(), /Relink Synthetic VFR/);
    await assert.rejects(store.relinkSource(id, createReadStream(newer)), error => {
      assert.deepEqual(error.details, { kind: 'frame-time', frame: 2, expected: 101_000, actual: 104_000 });
      return true;
    });
    assert.equal(store.view().assets[0].linked, false);
    await store.relinkSource(id, createReadStream(original));
    await store.render();
    const reportFile = await store.mediaFile('/export/verification.json');
    const report = JSON.parse(await readFile(reportFile.path));
    assert.equal(report.verified, true);
    assert.equal(report.frameCount, 5);
    assert.equal(report.originUs, 0);
    assert.deepEqual(report.outputPTS, [0, 70_000, 100_000, 160_000, 221_000]);
    assert.equal(report.durationUs, 241_000);
    const picture = await store.mediaFile('/export/picture.mp4');
    const result = await inspectPicture(picture.path, { output: true });
    assert.deepEqual([result.width, result.height], [160, 90]);
    assert.deepEqual(result.hashes, [4, 5, 6, 1, 2].map(frame => expected.hashes[frame]));
    const cap = await store.mediaFile('/export/captions.vtt');
    assert.equal(await readFile(cap.path, 'utf8'),
      'WEBVTT\n\n1\n00:00:00.000 --> 00:00:00.100\nMapped caption\n\n2\n00:00:00.160 --> 00:00:00.241\nMapped caption\n');

    const second = await store.importAsset(createReadStream(newer), 'Second camera.mp4');
    assert.equal(store.view().export.stale, true);
    await store.setEdit({ ...edit, clips: [edit.clips[0], { asset: second.id, start: 1, end: 3 }] }, store.view().revision);
    await store.render();
    const multicam = JSON.parse(await readFile((await store.mediaFile('/export/verification.json')).path, 'utf8'));
    assert.deepEqual(multicam.outputPTS, [0, 70_000, 100_000, 160_000, 224_000]);
    assert.deepEqual(multicam.originalInputs.map(input => input.id), [id, second.id]);
    assert.equal(multicam.cues.length, 1);
  } finally { await store.close(); }

  store = await openWorkspace(workspace);
  try {
    assert.equal(store.view().export.frames, 5);
    assert.equal(store.view().assets[0].linked, true);
  } finally { await store.close(); }
});
