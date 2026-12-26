import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import ffmpegPath from 'ffmpeg-static';
import { spawnSync } from 'node:child_process';
import { extendText, flowVideo, localTools, outOfPoints, phrasesFor, presenterText, speechFrom } from '../worker/flow/studio5.mjs';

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
  const copy = async () => {
    // Real clips are never byte-identical; a trailing note makes each one unique.
    const id = shots.length;
    const file = path.join(root, `shot-${id}.mp4`);
    await writeFile(file, Buffer.concat([await readFile(talk), Buffer.from(`\0\0\0\x0cfree${String(id).padStart(4, '0')}`, 'latin1')]));
    return file;
  };
  const tools = {
    ask: async ({ prompt }) => (prompt.includes('INVENTED FACTS') ? { unsupported: [] } : plan()),
    shoot: async (prompt, _folder, options) => { shots.push({ prompt, ...options }); return { status: 'DONE', file: await copy(), chatUrl: 'chat', approvals: [{ points: 5 }] }; },
    score: async () => 0.95,
    voice: async (_text, output) => writeFile(output, await readFile(voice)),
    music: async () => voice,
    ...overrides,
  };
  return { output: path.join(root, 'out'), tools, shots, talk };
}
const quiet = { log: () => {} };
const job = { brief: '产品：美睫，上班也合适' };

// A tone switched on in the given stretches, over steady room noise.
function sound(seconds, on, noise) {
  let seed = 7;
  return Int16Array.from({ length: seconds * 16000 }, (_, index) => {
    const t = index / 16000;
    seed = (seed * 16807) % 2147483647;
    const voice = on.some(([from, to]) => t >= from && t < to) ? 9000 * Math.sin(2 * Math.PI * 440 * t) : 0;
    return voice + noise * (seed / 1073741823.5 - 1);
  });
}

test('spoken parts are found in a quiet room and on a noisy street', () => {
  for (const noise of [5, 900]) {
    const speech = speechFrom(sound(4, [[0.3, 1.2], [1.6, 3.6]], noise));
    assert.equal(speech.length, 2);
    [0.3, 1.2, 1.6, 3.6].forEach((want, index) => assert.ok(Math.abs([speech[0].start, speech[0].end, speech[1].start, speech[1].end][index] - want) < 0.08));
  }
  assert.deepEqual(speechFrom(sound(3, [], 900)), []);
});

test('each spoken part gets its own words', () => {
  const parts = [{ start: 0.2, end: 2.6 }, { start: 2.9, end: 4.8 }, { start: 5.1, end: 5.9 }];
  assert.deepEqual(phrasesFor('老板，你只管专心做好服务。写广告、回消息这些事，交给它来盯！', parts).map((part) => part.text), ['老板你只管专心做好服务', '写广告回消息这些事', '交给它来盯']);
  assert.equal(phrasesFor('早上好今天真累', parts).map((part) => part.text).join(''), '早上好今天真累');
});

test('a whole ad is finished from Flow clips and the points are added up', { timeout: 240_000 }, async () => {
  const { output, tools, shots } = await setup();
  const manifest = await flowVideo(job, output, tools, quiet);
  assert.equal(manifest.status, 'DONE', manifest.error);
  assert.equal(shots.length, 7); // 4 presenter, 3 scenes; the cover is a still of her
  assert.equal(manifest.usage.flowPoints, 35);
  assert.ok(manifest.seconds > 8);
  // The presenter is one conversation on the original model; scenes use Lite.
  assert.deepEqual(shots.slice(0, 4).map((shot) => [shot.chatUrl ?? null, shot.maxPoints]), [[null, 30], ['chat', 30], ['chat', 30], ['chat', 30]]);
  assert.equal(shots[1].prompt, extendText(plan().segments[1]));
  assert.ok(shots.slice(4).every((shot) => shot.maxPoints === 7 && /Lite/.test(shot.prompt)));
  // Started again after a crash: nothing is shot or charged a second time.
  const again = await flowVideo(job, output, tools, quiet);
  assert.equal(again.status, 'DONE', again.error);
  assert.equal(shots.length, 7);
  assert.equal(again.usage.flowPoints, 35);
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

test('everything missing is told at once, before a point is spent', async () => {
  const { output, tools, shots } = await setup({ ready: async () => ['flow_account_not_logged_in', 'disk_nearly_full'] });
  const result = await flowVideo(job, output, tools, quiet);
  assert.equal(result.error, 'flow_account_not_logged_in + disk_nearly_full');
  assert.equal(result.totalPoints, 0);
  assert.equal(shots.length, 0);
  const root = await mkdtemp(path.join(os.tmpdir(), 'ready-'));
  const before = { ...process.env };
  Object.assign(process.env, { FLOW_PROFILES: path.join(root, 'none'), FLOW_ACCOUNTS: 'a@example.com' });
  delete process.env.FLOW_TABS;
  await writeFile(path.join(root, 'package.json'), '{}');
  await mkdir(path.join(root, 'node_modules', 'playwright'), { recursive: true });
  await writeFile(path.join(root, 'node_modules', 'playwright', 'index.js'), 'module.exports = { chromium: {} };');
  try { assert.deepEqual(await localTools(root, { customer: 'x', market: 'MY' }).ready(root), ['speech_checker_missing', 'flow_account_not_logged_in']); } finally { process.env = before; }
});
test('an unclear line is shot once more, the better take is kept and staff are told', { timeout: 240_000 }, async () => {
  const first = [0.6, 0.5];
  const { output, tools, shots } = await setup({ score: async (_clip, _line, folder) => (folder.endsWith('A1') ? first.shift() : 0.95) });
  const manifest = await flowVideo(job, output, tools, quiet);
  assert.equal(manifest.status, 'DONE', manifest.error);
  assert.equal(shots.length, 8);
  assert.equal(manifest.voiceScores[0], 0.6);
  assert.match(manifest.qaNote, /第 1 句/);
});

test('the presenter is told the exact line and never to add text', () => {
  const text = presenterText(plan(), plan().segments[0]);
  assert.ok(text.includes(`「${line}」`));
  assert.match(text, /不要任何字幕/);
});

test('an old video from the library is not accepted as a new clip', async () => {
  const { output, tools, talk } = await setup();
  const manifest = await flowVideo(job, output, { ...tools, shoot: async () => ({ status: 'DONE', file: talk, approvals: [{ points: 5 }] }) }, quiet);
  assert.equal(manifest.status, 'FAILED');
  assert.match(manifest.error, /A2:OLD_VIDEO/);
});

test('one job stops at its points limit', async () => {
  const { output, tools, shots } = await setup();
  const manifest = await flowVideo({ ...job, maxPoints: 40 }, output, tools, quiet);
  assert.equal(shots.length, 3); // 5 + 5 + 5, a fourth could pass 40
  assert.match(manifest.error, /flow_points_limit/);
});

test('an empty Flow account stops the job at once and says when it refills', async () => {
  // Wording recorded from Flow on 2026-12-23.
  const agentText = '本次使用 Omni 1.2 Flash 将视频延长 8 秒需要 24 积分，但您当前仅剩 2 积分（将于 2026-12-23 14:43 UTC 刷新）。';
  assert.equal(outOfPoints({ agentText }), '剩 2 点，2026-12-23 14:43 UTC 刷新');
  assert.equal(outOfPoints({ agentText: '要消耗 24 个点数，开始生成这 1 个视频吗？' }), null);
  let calls = 0;
  const { output, tools } = await setup();
  const { shoot } = tools;
  const manifest = await flowVideo(job, output, { ...tools, shoot: async (...args) => { calls += 1; return calls < 3 ? shoot(...args) : { status: 'FAILED', error: { code: 'NOT_STARTED' }, agentText }; } }, quiet);
  assert.equal(calls, 3);
  assert.match(manifest.error, /flow_no_points:剩 2 点/);
  assert.equal(manifest.usage.flowPoints, 10);
});

test('the Chrome profile that holds the wanted account is found and kept', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'runner-'));
  const [first, second] = [path.join(root, 'p1'), path.join(root, 'p2')];
  for (const folder of [first, second, path.join(root, 'state', 'customers'), path.join(root, 'clip')]) await mkdir(folder, { recursive: true });
  // Stands in for flow-runner: only the second profile has the account.
  await writeFile(path.join(root, 'flow-runner.mjs'), `
    import fs from 'node:fs'; import path from 'node:path';
    const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
    fs.appendFileSync(${JSON.stringify(path.join(root, 'calls.txt'))}, path.basename(arg('--profile')) + '\\n');
    const ok = arg('--profile').endsWith('p2');
    fs.writeFileSync(path.join(arg('--out'), Date.now() + '-' + process.pid + '-result.json'), JSON.stringify(ok ? { status: 'DONE', file: 'x.mp4', projectUrl: 'project' } : { status: 'FAILED', error: { code: 'WRONG_ACCOUNT' } }));`);
  const saved = { ...process.env };
  try {
    Object.assign(process.env, { FLOW_TABS: '0', FLOW_ACCOUNT: 'owner@example.com', FLOW_PROFILES: [path.join(root, 'missing'), first, second].join(';') });
    const tools = localTools(root, { customer: 'c', market: 'MY' });
    assert.equal((await tools.shoot('a', path.join(root, 'clip'), { maxPoints: 7 })).status, 'DONE');
    assert.equal((await tools.shoot('b', path.join(root, 'clip'), { maxPoints: 7 })).status, 'DONE');
    assert.deepEqual((await readFile(path.join(root, 'calls.txt'), 'utf8')).trim().split('\n'), ['p1', 'p2', 'p2']);
    assert.equal((await readdir(path.join(root, 'state', 'customers'))).length, 1);
    process.env.FLOW_PROFILES = first;
    await assert.rejects(localTools(root, { customer: 'c', market: 'MY' }).shoot('c', path.join(root, 'clip'), { maxPoints: 7 }), /flow_account_not_logged_in/);
  } finally { process.env = saved; }
});

// Stands in for flow-runner: account a is signed in on p1, b on p2; a runs dry.
async function runnerWith({ dryAfter }) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'accounts-'));
  for (const folder of ['p1', 'p2', path.join('state', 'customers')]) await mkdir(path.join(root, folder), { recursive: true });
  const clip = path.join(root, 'talk.mp4');
  make(['-f', 'lavfi', '-i', 'color=c=0x808080:s=180x320:r=30:d=4', '-f', 'lavfi', '-i', "sine=f=440:d=4,volume='if(between(t,1.2,1.6)+between(t,2.3,2.7)+gt(t,3.6),0,1)':eval=frame", '-shortest', clip]);
  await writeFile(path.join(root, 'flow-runner.mjs'), `
    import fs from 'node:fs'; import path from 'node:path';
    const root = ${JSON.stringify(root)};
    const arg = (name) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
    const log = path.join(root, 'calls.txt');
    const save = (value) => fs.writeFileSync(path.join(arg('--out'), Date.now() + '-' + process.pid + '-result.json'), JSON.stringify(value));
    const home = { 'a@example.com': 'p1', 'b@example.com': 'p2' }[arg('--expect-email')];
    if (path.basename(arg('--profile')) !== home) { save({ status: 'FAILED', error: { code: 'WRONG_ACCOUNT' } }); process.exit(1); }
    const past = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\\n').filter((line) => line.startsWith('p1 ok')).length : 0;
    const dry = home === 'p1' && past >= ${dryAfter};
    fs.appendFileSync(log, home + (dry ? ' dry ' : ' ok ') + (arg('--chat') ? 'chat' : 'new') + '\\n');
    if (dry) { save({ status: 'FAILED', error: { code: 'NOT_STARTED' }, agentText: '需要 24 积分，但您当前仅剩 2 积分（将于 2026-12-23 14:43 UTC 刷新）' }); process.exit(1); }
    const file = path.join(arg('--out'), Date.now() + '-' + process.pid + '.mp4');
    fs.writeFileSync(file, Buffer.concat([fs.readFileSync(path.join(root, 'talk.mp4')), Buffer.from('\\0\\0\\0\\x10free' + String(process.pid).padStart(8, '0'), 'latin1')]));
    save({ status: 'DONE', file, projectUrl: 'https://flow.test/' + home, chatUrl: 'https://flow.test/' + home + '/chat', approvals: [{ points: 5 }] });`);
  return root;
}
const withEnv = async (values, work) => {
  const saved = { ...process.env };
  try { Object.assign(process.env, values); return await work(); } finally { process.env = saved; }
};

test('an account that runs out is replaced and the presenter starts again on the next one', { timeout: 240_000 }, async () => {
  const root = await runnerWith({ dryAfter: 2 });
  await withEnv({ FLOW_TABS: '0', FLOW_ACCOUNTS: 'a@example.com;b@example.com', FLOW_PROFILES: `${path.join(root, 'p1')};${path.join(root, 'p2')}` }, async () => {
    const { output, tools } = await setup();
    const manifest = await flowVideo(job, output, { ...tools, shoot: localTools(root, { customer: 'c', market: 'MY' }).shoot }, quiet);
    assert.equal(manifest.status, 'DONE', manifest.error);
    const calls = (await readFile(path.join(root, 'calls.txt'), 'utf8')).trim().split('\n');
    assert.deepEqual(calls.slice(0, 7), ['p1 ok new', 'p1 ok chat', 'p1 dry chat', 'p2 ok new', 'p2 ok chat', 'p2 ok chat', 'p2 ok chat']);
    assert.ok(calls.slice(7).every((call) => call === 'p2 ok new')); // scenes and cover stay on the working account
    assert.match(manifest.notes.join(), /已自动换账号/);
    assert.equal(manifest.usage.flowPoints, 5 * 9); // what the first account spent is counted too
  });
});

test('with every account empty the job stops and says when points return', async () => {
  const root = await runnerWith({ dryAfter: 0 });
  await withEnv({ FLOW_TABS: '0', FLOW_ACCOUNTS: 'a@example.com', FLOW_PROFILES: path.join(root, 'p1') }, async () => {
    const { output, tools } = await setup();
    const manifest = await flowVideo(job, output, { ...tools, shoot: localTools(root, { customer: 'c', market: 'MY' }).shoot }, quiet);
    assert.match(manifest.error, /flow_no_points:剩 2 点，2026-12-23 14:43 UTC 刷新/);
    assert.equal(manifest.usage.flowPoints, 0);
  });
});

test('an approved storyboard is filmed as it is, and the closing voice is made only once', { timeout: 240_000 }, async () => {
  const asked = [];
  let voices = 0;
  const { output, tools } = await setup({ ask: async () => { asked.push(1); return plan(); } });
  const { voice } = tools;
  const own = { ...tools, voice: async (...args) => { voices += 1; return voice(...args); } };
  const first = await flowVideo({ ...job, plan: plan() }, path.join(output, 'one'), own, quiet);
  assert.equal(first.status, 'DONE', first.error);
  assert.ok(first.timing.A1 >= 0 && first.timing.edit >= 0);
  assert.equal((await flowVideo({ ...job, plan: plan() }, path.join(output, 'two'), own, quiet)).status, 'DONE');
  assert.equal(asked.length, 0);
  assert.equal(voices, 1);
  const broken = await flowVideo({ ...job, plan: { ...plan(), segments: [] } }, path.join(output, 'three'), own, quiet);
  assert.match(broken.error, /flow_given_plan_invalid/);
});
test('the ready storyboards of the test loop pass every rule', async () => {
  const { planProblems } = await import('../api/_viral-plan.mjs');
  const example = JSON.parse(await readFile(new URL('../worker/flow/examples/lash.json', import.meta.url), 'utf8'));
  assert.deepEqual(planProblems(example.plan, example.brief, 28), []);
});

test('scenes and cover are filmed beside the presenter, and her other lines side by side once she exists', { timeout: 240_000 }, async () => {
  const { output, tools } = await setup();
  const { shoot } = tools;
  const order = [];
  let now = 0;
  let most = 0;
  let closed = 0;
  const own = { ...tools, lanes: 3, mayUpload: true, close: async () => { closed += 1; }, shoot: async (prompt, folder, options) => {
    const name = path.basename(folder);
    order.push(`+${name}`); now += 1; most = Math.max(most, now);
    await new Promise((resolve) => setTimeout(resolve, 150));
    const result = await shoot(prompt, folder, options);
    now -= 1; order.push(`-${name}`);
    return result;
  } };
  const manifest = await flowVideo({ ...job, plan: plan() }, path.join(output, 'beside'), own, quiet);
  assert.equal(manifest.status, 'DONE', manifest.error);
  assert.ok(most >= 4, `scenes and her other lines at the same time: ${most}`);
  assert.ok(order.indexOf('+B1') < order.indexOf('-A1'), 'scenes wait for nobody');
  assert.ok(order.indexOf('-A1') < order.indexOf('+A2') && order.indexOf('+A4') < order.indexOf('-A2'));
  assert.equal(closed, 1);
});

test('an unclear line filmed from her picture is filmed once more, beside the others', { timeout: 240_000 }, async () => {
  const heard = [0.17, 0.97];
  const { output, tools, shots } = await setup({ score: async (_clip, _line, folder) => (folder.endsWith('A3') ? heard.shift() : 0.95) });
  const manifest = await flowVideo({ ...job, plan: plan() }, path.join(output, 'again'), { ...tools, lanes: 4, mayUpload: true }, quiet);
  assert.equal(manifest.status, 'DONE', manifest.error);
  assert.equal(manifest.steps.filter((step) => step.name === 'A3').length, 2);
  assert.equal(manifest.voiceScores[2], 0.97);
  assert.equal(manifest.qaNote, undefined);
  assert.equal(shots.filter((shot) => shot.images).length, 4, 'lines 2 to 4 and the second take of line 3');
});

test('a line with a few unclear words does not hold the film up; one that is mostly wrong still gets its second take', { timeout: 240_000 }, async () => {
  // Side by side from her picture, and one after another: both film a line again.
  for (const lanes of [4, 1]) {
    const run = async (name, first, limit) => {
      const heard = [first, 0.97];
      const { output, tools } = await setup({ score: async (_clip, _line, folder) => (folder.endsWith('A3') ? heard.shift() : 0.95) });
      const own = { ...tools, lanes, mayUpload: true, redoUntilMs: limit };
      const manifest = await flowVideo({ ...job, presenterTier: 'lite', plan: plan() }, path.join(output, name), own, quiet);
      assert.equal(manifest.status, 'DONE', manifest.error);
      return { manifest, takes: manifest.steps.filter((step) => step.name === 'A3') };
    };
    // Too late already: the first take stays, and staff are told.
    const late = await run('late', 0.7, 1);
    assert.equal(late.takes.length, 1, `lanes ${lanes}`);
    assert.equal(late.manifest.voiceScores[2], 0.7);
    assert.match(late.manifest.qaNote, /第 3 句/);
    assert.match(late.manifest.notes.join(), /TOO_LATE/);
    // Mostly wrong words are worth the wait.
    const wrong = await run('wrong', 0.3, 1);
    assert.equal(wrong.takes.length, 2, `lanes ${lanes}`);
    assert.equal(wrong.manifest.voiceScores[2], 0.97);
  }
});

test('a second take that Flow fails is not tried again once the limit has passed', { timeout: 240_000 }, async () => {
  // 2026-12-26: three failures in a row held the whole film up for eight minutes.
  const heard = [0.7, 0.97];
  const { output, tools } = await setup({ score: async (_clip, _line, folder) => (folder.endsWith('A3') ? heard.shift() : 0.95) });
  const now = Date.now;
  let asked = 0;
  let passed = 0;
  Date.now = () => now() + passed;
  try {
    const manifest = await flowVideo({ ...job, plan: plan() }, path.join(output, 'failing'), { ...tools, lanes: 4, mayUpload: true, redoUntilMs: 10 * 60_000, shoot: async (prompt, folder, options) => {
      if (path.basename(folder) === 'A3' && (asked += 1) > 1) {
        passed = 11 * 60_000; // the failure itself takes the film past the limit
        return { status: 'ERROR', error: { code: 'GEN_FAILED', message: 'Flow could not make this clip' } };
      }
      return tools.shoot(prompt, folder, options);
    } }, quiet);
    assert.equal(manifest.status, 'DONE', manifest.error);
    assert.equal(manifest.steps.filter((step) => step.name === 'A3').length, 2, 'the second take is tried once');
    assert.equal(manifest.voiceScores[2], 0.7);
  } finally { Date.now = now; }
});

test('a line Flow takes away is asked for again calmly, from her picture: the face stays the same', { timeout: 240_000 }, async () => {
  const { output, tools } = await setup();
  const { shoot } = tools;
  const asked = [];
  const own = { ...tools, lanes: 4, mayUpload: true, shoot: async (prompt, folder, options) => {
    if (path.basename(folder) === 'A2') {
      asked.push({ prompt, picture: Boolean(options.images) });
      if (!prompt.includes('表情自然放松')) return { status: 'ERROR', error: { code: 'DELETED', message: 'Flow took the clip away' }, approvals: [{ points: 5 }] };
    }
    return shoot(prompt, folder, options);
  } };
  const manifest = await flowVideo({ ...job, presenterTier: 'lite', plan: plan() }, path.join(output, 'taken'), own, quiet);
  assert.equal(manifest.status, 'DONE', manifest.error);
  assert.equal(asked.length, 2, 'asked once more, not three times');
  assert.ok(asked.every((one) => one.picture), 'never without her picture');
  assert.equal(asked[1].prompt.includes(plan().segments[1].line), true, 'the same words');
  assert.equal((manifest.notes ?? []).join().includes('没成功'), false);
});

test('the cover is the presenter of this film: a chosen still, cut out, no clip of its own; a change keeps it', { timeout: 240_000 }, async () => {
  const asked = [];
  const cuts = [];
  const { output, tools, shots } = await setup({
    look: async ({ prompt }) => { asked.push(prompt); return { best: 2 }; },
    cut: async (picture, to) => { cuts.push(picture); await writeFile(to, await sharp({ create: { width: 300, height: 500, channels: 4, background: { r: 200, g: 120, b: 90, alpha: 1 } } }).png().toBuffer()); return true; },
  });
  const first = path.join(output, 'one');
  const manifest = await flowVideo({ ...job, customer: 'c', plan: plan() }, first, tools, quiet);
  assert.equal(manifest.status, 'DONE', manifest.error);
  assert.equal(shots.filter((shot) => shot.prompt.includes('绿色幕布')).length, 0);
  assert.equal(asked.length, 1);
  assert.equal(cuts.length, 1);
  const filmed = shots.length;
  const changed = { ...plan(), cover: { ...plan().cover, line1: '换一个' } };
  tools.ask = async ({ prompt }) => (prompt.includes('INVENTED FACTS') ? { unsupported: [] } : { understood: 'x', parts: ['cover'], plan: changed, lasting: [] });
  const second = await flowVideo({ ...job, customer: 'c', previous: first, revision: '封面换字' }, path.join(output, 'two'), tools, quiet);
  assert.equal(second.status, 'DONE', second.error);
  assert.equal(shots.length, filmed);
  assert.equal(asked.length, 1, 'the same still again');
});

test('without a cut-out the still itself makes the cover, and the film is finished', { timeout: 240_000 }, async () => {
  const { output, tools } = await setup({ cut: async () => false, look: async () => { throw new Error('no answer'); } });
  const manifest = await flowVideo({ ...job, plan: plan() }, path.join(output, 'plain'), tools, quiet);
  assert.equal(manifest.status, 'DONE', manifest.error);
  assert.ok(manifest.cover);
});
