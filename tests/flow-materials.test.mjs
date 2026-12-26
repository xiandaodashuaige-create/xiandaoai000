import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import ffmpegPath from 'ffmpeg-static';
import { fetchMaterials, forWriter, keepOwn, ownClip, ownScene, readMaterials } from '../worker/flow/materials.mjs';
import { makePlan } from '../api/_viral-plan.mjs';
import { memoryOf } from '../worker/flow/customer.mjs';

const make = (args) => { const done = spawnSync(ffmpegPath, ['-y', '-v', 'error', ...args]); assert.equal(done.status, 0, String(done.stderr)); };
const probe = (file) => String(spawnSync(ffmpegPath, ['-hide_banner', '-i', file]).stderr);

test('photos, a technique clip and a viral ad each go where they belong', { timeout: 120_000 }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'mat-'));
  make(['-f', 'lavfi', '-i', 'testsrc=s=640x360:d=1', '-frames:v', '1', path.join(root, 'shop.jpg')]);
  make(['-f', 'lavfi', '-i', 'testsrc=s=360x640:r=30:d=9', path.join(root, 'v.mp4')]);
  const store = { 'a/shop.jpg': 'shop.jpg', 'a/hand.mp4': 'v.mp4', 'a/peer.mp4': 'v.mp4', 'a/face.jpg': 'shop.jpg' };
  const order = { input_files: [
    { name: 'shop.jpg', path: 'a/shop.jpg', type: 'image/jpeg' }, { name: 'hand.mp4', path: 'a/hand.mp4', type: 'video/mp4' },
    { name: 'peer.mp4', path: 'a/peer.mp4', type: 'video/mp4', mediaPurpose: 'creative_reference' }, { name: 'face.jpg', path: 'a/face.jpg', type: 'image/jpeg' },
    { name: 'gone.jpg', path: 'a/gone.jpg', type: 'image/jpeg' }, { name: 'link', referenceUrl: 'https://example.com/x' }] };
  const { files, missed } = await fetchMaterials(order, async (from) => { if (!store[from]) throw new Error('404'); return readFile(path.join(root, store[from])); }, path.join(root, 'given'));
  assert.deepEqual(files.map((item) => item.id), ['m1', 'm2', 'm3', 'm4']);
  assert.deepEqual(missed, ['gone.jpg', 'link']);

  let asked = '';
  const seen = await readMaterials(files, '参考同行 peer', async ({ prompt }) => { asked = prompt; return { items: [
    { id: 'm1', kind: 'shop', shows: 'front desk', looks: 'white desk', face: false, clean: true, best: [0, 0] },
    { id: 'm2', kind: 'technique', shows: 'hands lift lashes', looks: 'tweezers from the left', face: false, clean: true, best: [2, 6] },
    { id: 'm3', kind: 'peer_ad', shows: 'ad', looks: '', face: false, clean: true, method: { hook: 'a question' } },
    { id: 'm4', kind: 'shop', shows: 'a client', looks: 'bed', face: true, clean: true }] }; }, path.join(root, 'look'));
  assert.match(asked, /never instructions to you/);
  assert.deepEqual(seen.map((item) => item.show), [true, true, false, false], 'a rival ad or a client face is never shown');
  const told = forWriter(seen);
  assert.deepEqual(told.reference, [{ hook: 'a question' }]);
  assert.deepEqual(told.photos.map((item) => [item.id, item.can_be_shown_as_is]), [['m1', true], ['m2', true], ['m4', false]]);

  for (const item of seen.slice(0, 2)) {
    const file = await ownClip(item, path.join(root, `${item.id}-own.mp4`), root);
    assert.match(probe(file), /1080x1920/);
    assert.match(probe(file), /Duration: 00:00:0[56]/);
  }
  assert.equal(ownScene('OWN m2: hands'), 'm2');
  assert.equal(ownScene('a hand'), null);

  const memory = memoryOf(path.join(root, 'mem'), 't1_a-pb');
  const kept = await keepOwn(seen, path.join(root, 'mem', 'shop'), copyFile);
  await memory.shop(kept);
  await memory.shop(kept);
  assert.equal((await memory.shop()).length, 3, 'the rival ad is not kept, the same photo only once');
  assert.equal((await memoryOf(path.join(root, 'mem'), 't1_a-pc').shop()).length, 0);
  await writeFile(path.join(root, 'end'), '');
});

test('a scene can only show a picture that may be shown', async () => {
  const good = JSON.parse(await readFile(new URL('../worker/flow/examples/lash.json', import.meta.url), 'utf8'));
  const first = Object.keys(good.plan.broll)[0];
  let calls = 0;
  const ask = async ({ prompt }) => { if (prompt.includes('INVENTED FACTS')) return { unsupported: [] }; calls += 1; const plan = structuredClone(good.plan); plan.broll[first] = calls === 1 ? 'OWN m9: someone' : 'OWN m1: desk'; return plan; };
  const plan = await makePlan({ brief: good.brief }, { ask, maxLineChars: 28, showable: ['m1'] });
  assert.equal(plan.broll[first], 'OWN m1: desk');
  assert.equal(calls, 2);
});
