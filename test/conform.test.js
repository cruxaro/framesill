import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileDigest, inspectPicture } from '../lib/ffmpeg.js';
import { openWorkspace } from '../lib/workspace.js';
import { fixtureTimes, makeFixture } from './fixtures.js';

async function mediaBytes(store, path) {
  const media = await store.openMedia(path);
  assert.ok(media);
  try { return await media.fd.readFile(); }
  finally { await media.fd.close(); }
}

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
    const proxy = join(dir, 'editing-proxy.mp4');
    await writeFile(proxy, await mediaBytes(store, '/media/' + id + '/proxy.mp4'));
    const proxyEvidence = await inspectPicture(proxy, { hashes: false });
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
    const firstRevision = store.view().export.revision;
    const firstExport = '/export/' + firstRevision + '/';
    const report = JSON.parse(await mediaBytes(store, firstExport + 'verification.json'));
    assert.equal(report.verified, true);
    assert.equal(report.exportRevision, firstRevision);
    assert.equal(report.frameCount, 5);
    assert.equal(report.originUs, 0);
    assert.deepEqual(report.outputPTS, [0, 70_000, 100_000, 160_000, 221_000]);
    assert.equal(report.durationUs, 241_000);
    const picture = join(dir, 'verified.mp4');
    await writeFile(picture, await mediaBytes(store, firstExport + 'picture.mp4'));
    const result = await inspectPicture(picture, { output: true });
    assert.deepEqual([result.width, result.height], [160, 90]);
    assert.deepEqual(result.hashes, [4, 5, 6, 1, 2].map(frame => expected.hashes[frame]));
    assert.equal((await mediaBytes(store, firstExport + 'captions.vtt')).toString(),
      'WEBVTT\n\n1\n00:00:00.000 --> 00:00:00.100\nMapped caption\n\n2\n00:00:00.160 --> 00:00:00.241\nMapped caption\n');

    const pinned = await store.openMedia(firstExport + 'picture.mp4');
    try {
      const second = await store.importAsset(createReadStream(newer), 'Second camera.mp4');
      assert.equal(store.view().export.stale, true);
      await store.setEdit({ ...edit, clips: [edit.clips[0], { asset: second.id, start: 1, end: 3 }] }, store.view().revision);
      await store.render();
      const secondRevision = store.view().export.revision;
      const multicam = JSON.parse(await mediaBytes(store, '/export/' + secondRevision + '/verification.json'));
      assert.deepEqual(multicam.outputPTS, [0, 70_000, 100_000, 160_000, 224_000]);
      assert.deepEqual(multicam.originalInputs.map(input => input.id), [id, second.id]);
      assert.equal(multicam.cues.length, 1);
      for (const name of ['picture.mp4', 'captions.vtt', 'verification.json']) {
        await assert.rejects(store.openMedia(firstExport + name), error => {
          assert.deepEqual(error.details, { kind: 'stale-export', requestedRevision: firstRevision, currentRevision: secondRevision });
          return true;
        });
      }
      assert.equal(await store.openMedia('/export/picture.mp4'), null);
      await store.render(); // Reuses the first render's on-disk slot.
      assert.deepEqual(await pinned.fd.readFile(), await readFile(picture));
    } finally { await pinned.fd.close(); }
  } finally { await store.close(); }

  store = await openWorkspace(workspace);
  try {
    assert.equal(store.view().export.frames, 5);
    assert.equal(store.view().assets[0].linked, true);
  } finally { await store.close(); }
});

test('a relink that cannot publish workspace state preserves the accepted original and can be retried', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'framesill-relink-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const original = join(dir, 'original.mp4');
  const wrapper = join(dir, 'wrapper.mp4');
  await makeFixture(original);
  // Add a valid empty MP4 free box so the decoded frames match but the bytes differ.
  await writeFile(wrapper, Buffer.concat([await readFile(original), Buffer.from([0, 0, 0, 8, 102, 114, 101, 101])]));
  const oldDigest = await fileDigest(original);
  const newDigest = await fileDigest(wrapper);
  assert.notEqual(oldDigest, newDigest);
  const workspace = join(dir, 'workspace');
  let store = await openWorkspace(workspace);
  let id;
  try {
    ({ id } = await store.importAsset(createReadStream(original), 'Camera.mp4'));
    const version = store.view().revision;
    const marker = join(workspace, 'workspace.json.pending');
    await writeFile(marker, 'interrupted journal publication');
    await assert.rejects(store.relinkSource(id, createReadStream(wrapper)), error => error.code === 'EEXIST');
    assert.equal(store.view().revision, version);
    assert.equal(await fileDigest(join(workspace, id, 'original')), oldDigest);
    assert.equal(await fileDigest(join(workspace, id, 'original-alt')), newDigest);
    await unlink(marker);
  } finally { await store.close(); }

  store = await openWorkspace(workspace);
  try {
    await store.setEdit({ version: 1, clips: [{ asset: id, start: 1, end: 2 }], captions: [] }, store.view().revision);
    await store.render();
    const previous = JSON.parse(await mediaBytes(store, '/export/' + store.view().export.revision + '/verification.json'));
    assert.equal(previous.originalInputs[0].sha256, oldDigest);
    await store.relinkSource(id, createReadStream(wrapper));
    await store.render();
    const relinked = JSON.parse(await mediaBytes(store, '/export/' + store.view().export.revision + '/verification.json'));
    assert.equal(relinked.originalInputs[0].sha256, newDigest);
    await store.unlinkSource(id);
    for (const name of ['original', 'original-alt']) {
      await assert.rejects(readFile(join(workspace, id, name)), error => error.code === 'ENOENT');
    }
  } finally { await store.close(); }
});
