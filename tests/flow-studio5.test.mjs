import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import ffmpegPath from 'ffmpeg-static';
import { spawnSync } from 'node:child_process';
import { flowVideo, phrasesFor, presenterText, speechFrom } from '../worker/flow/studio5.mjs';

const P = { kind: 'presenter' };
const line = '每天早上赶着去打卡，画眼线刷睫毛，真的让人特别心累。';
const segment = (id) => ({ setting: 'office', mood: 'tired', line, beats: [
  { text: '每天早上赶着去打卡', big: null, visual: P },
  { text: '画眼线刷睫毛', big: null, visual: id ? { kind: 'broll', id } : P },
  { text: '真的让人特别心累', big: ['真的让人', '特别心累'], visual: P },
] });
const plan = () => ({
  offerType: 'service', brand: { name: '轻羽美睫', say: 'qing yu mei jie' }, people: 'Malaysian Chinese women', presenter: '28-year-old Malaysian Chinese woman',
  topLine: ['通勤美睫', '自然'], cover: { line1: '通勤早起', line2: '好累想睡', sub: '自然美睫', badge: '轻羽美睫' },
  segments: [segment(null), segment('b1'), segment('b2'), segment('b3')], broll: { b1: 'mirror', b2: 'tweezers', b3: 'blink' },
  cta: { spoken: '欢迎预约。', line1: '自然美睫', line2: '上班合适', button: 'WhatsApp预约', sub: '轻羽美睫' },
});
const make = (args) => { const done = spawnSync(ffmpegPath, ['-y', '-v', 'error', ...args]); assert.equal(done.status, 0, String(done.stderr)); };

async function setup(overrides = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'studio5-'));
  const talk = path.join(root, 'talk.mp4');
  const voice = path.join(root, 'voice.wav');
  // Three tones with gaps stand in for three spoken clauses.
  make(['-f', 'lavfi', '-i', 'color=c=0x808080:s=180x320:r=30:d=4', '-f', 'lavfi', '-i', "sine=f=440:d=4,volume='if(between(t,1.2,1.6)+between(t,2.3,2.7)+gt(t,3.6),0,1)':eval=frame", '-shortest', talk]);
  make(['-f', 'lavfi', '-i', 'sine=f=440:d=1', voice]);
  const shots = [];
  const tools = {
    ask: async ({ prompt }) => (prompt.includes('INVENTED FACTS') ? { unsupported: [] } : plan()),
    shoot: async (prompt) => { shots.push(prompt); return { status: 'DONE', file: talk, approvals: [{ points: 5 }] }; },
    score: async () => 0.95,
    voice: async (_text, output) => writeFile(output, await readFile(voice)),
    music: async () => voice,
    ...overrides,
  };
  return { output: path.join(root, 'out'), tools, shots, talk };
}
const quiet = { log: () => {} };
const job = { brief: '产品：美睫，上班也合适' };

test('silences become the timing of each clause', () => {
  const speech = speechFrom('silence_start: 1.2\nsilence_end: 1.6 | x\nsilence_start: 3.6', 4);
  assert.deepEqual(speech, [{ start: 0, end: 1.2 }, { start: 1.6, end: 3.6 }]);
  assert.deepEqual(phrasesFor('早上好，今天真累。', speech).map((part) => part.text), ['早上好', '今天真累']);
  assert.equal(phrasesFor('早上好今天真累', speech).map((part) => part.text).join(''), '早上好今天真累');
});

test('a whole ad is finished from Flow clips and the points are added up', { timeout: 240_000 }, async () => {
  const { output, tools, shots } = await setup();
  const manifest = await flowVideo(job, output, tools, quiet);
  assert.equal(manifest.status, 'DONE', manifest.error);
  assert.equal(shots.length, 8); // 4 presenter, 3 scenes, 1 cover
  assert.equal(manifest.usage.flowPoints, 40);
  assert.ok(manifest.seconds > 8);
  // Started again after a crash: nothing is shot or charged a second time.
  const again = await flowVideo(job, output, tools, quiet);
  assert.equal(again.status, 'DONE', again.error);
  assert.equal(shots.length, 8);
  assert.equal(again.usage.flowPoints, 40);
});

test('refunded failures are retried, possibly charged ones are not', async () => {
  let calls = 0;
  const refunded = await setup({ shoot: async () => { calls += 1; return { status: 'FAILED', error: { code: 'GEN_FAILED' }, approvals: [{ points: 5 }] }; } });
  const one = await flowVideo(job, refunded.output, refunded.tools, quiet);
  assert.equal(one.status, 'FAILED');
  assert.equal(calls, 3);
  assert.equal(one.usage.flowPoints, 0);
  calls = 0;
  const charged = await setup({ shoot: async () => { calls += 1; return { status: 'FAILED', error: { code: 'DOWNLOAD_FAIL' }, approvals: [{ points: 5 }] }; } });
  const two = await flowVideo(job, charged.output, charged.tools, quiet);
  assert.equal(calls, 1);
  assert.equal(two.usage.flowPoints, 5);
});

test('no points are spent when the free local steps fail', async () => {
  const { output, tools, shots } = await setup({ voice: async () => { throw new Error('flow_voiceover_failed'); } });
  const manifest = await flowVideo(job, output, tools, quiet);
  assert.equal(manifest.status, 'FAILED');
  assert.equal(shots.length, 0);
});

test('an unclear line is shot once more, the better take is kept and staff are told', { timeout: 240_000 }, async () => {
  const scores = [0.6, 0.5, 0.95, 0.95, 0.95];
  const { output, tools, shots } = await setup({ score: async () => scores.shift() });
  const manifest = await flowVideo(job, output, tools, quiet);
  assert.equal(manifest.status, 'DONE', manifest.error);
  assert.equal(shots.length, 9);
  assert.equal(manifest.voiceScores[0], 0.6);
  assert.match(manifest.qaNote, /第 1 句/);
});

test('the presenter is told the exact line and never to add text', () => {
  const text = presenterText(plan(), plan().segments[0]);
  assert.ok(text.includes(`「${line}」`));
  assert.match(text, /不要任何字幕/);
});
