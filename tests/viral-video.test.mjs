import test from 'node:test';
import assert from 'node:assert/strict';
import { generateShot, geminiErrorCode, speak } from '../api/_gemini-media.mjs';
import { beatTimes, makePlan, planProblems, presenterPrompt, secondsFor, speechProblem } from '../api/_viral-plan.mjs';
import { assText, buildTimeline, createSheet } from '../api/_viral-compose.mjs';
import { createLedger, fullVideoEnabled, renderFullVideo } from '../api/_viral-video.mjs';
import { fullVideoFor } from '../api/video-worker.mjs';

const P = { kind: 'presenter' };
const segment = (line, texts, visual = P) => ({ setting: 'salon', mood: 'warm', line, beats: texts.map((text, index) => ({ text, big: null, visual: index ? visual : P })) });
const plan = () => ({
  brand: { name: '鹿联', say: 'lu lian' }, presenter: 'woman in a blue blazer', topLine: ['美容院老板', '有帮手'],
  cover: { line1: '美容院老板', line2: '广告交给我', sub: '你只管做好服务' },
  segments: [
    segment('广告我来负责，你只管做好服务。', ['广告我来负责', '你只管做好服务']),
    segment('很多店不是手艺不好，是没人知道你。', ['很多店不是手艺不好', '是没人知道你'], { kind: 'broll', id: 'b1' }),
    segment('这是我们鹿联的广告员工。', ['这是我们鹿联的', '广告员工'], { kind: 'broll', id: 'b2' }),
  ],
  broll: { b1: 'empty salon', b2: 'busy salon' },
  cta: { spoken: '现在就 WhatsApp 我们，先看看你的店！', button: 'WhatsApp 我们' },
});
const KEY = 'test-key-value';
const env = { GEMINI_API_KEY: KEY, GEMINI_FULL_VIDEO_ENABLED: 'true' };
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const video = { type: 'video', data: Buffer.from('mp4').toString('base64') };
const made = { id: 'v1_abc', steps: [{ content: [video] }], usage: { output_tokens_by_modality: [{ modality: 'video', tokens: 46336 }] } };

test('one shot sends the agreed request and reports real usage', async () => {
  const calls = [];
  const shot = await generateShot({ prompt: 'p', seconds: 8, referenceImage: Buffer.from('jpg') }, { env, fetcher: async (url, init) => { calls.push({ url, init }); return reply(made); } });
  assert.equal(calls.length, 1);
  assert.ok(!calls[0].url.includes(KEY), 'the key never goes into the address');
  const body = JSON.parse(calls[0].init.body);
  assert.deepEqual(body.response_format, { type: 'video', aspect_ratio: '9:16', resolution: '720p', duration: '8s' });
  assert.equal(body.model, 'gemini-omni-1.2-flash');
  assert.equal(body.input[0].type, 'image');
  assert.equal(shot.videoTokens, 46336);
  assert.equal(shot.interactionId, 'v1_abc');
});

test('a paid clip missing from the reply is fetched by id, not shot again', async () => {
  const methods = [];
  const shot = await generateShot({ prompt: 'p', seconds: 3 }, { env, fetcher: async (_url, init) => { methods.push(init.method); return reply(init.method === 'POST' ? { ...made, steps: [] } : made); } });
  assert.deepEqual(methods, ['POST', 'GET']);
  assert.equal(shot.data.toString(), 'mp4');
});

test('failures become safe codes and are never retried here', async () => {
  assert.equal(geminiErrorCode(403, 'Your billing account has a payment or verification issue.'), 'gemini_billing');
  assert.equal(geminiErrorCode(400, 'Request blocked due to prohibited content guidelines.'), 'gemini_content_blocked');
  assert.equal(geminiErrorCode(429), 'gemini_rate_limited');
  let calls = 0;
  await assert.rejects(generateShot({ prompt: 'p', seconds: 3 }, { env, fetcher: async () => { calls += 1; throw new Error(`socket ${KEY}`); } }), (error) => error.message === 'gemini_result_unknown');
  assert.equal(calls, 1);
});

test('the voice-over request holds only the words to be heard', async () => {
  let body;
  await speak({ text: '现在就联系' }, { env, fetcher: async (_url, init) => { body = JSON.parse(init.body); return reply({ candidates: [{ content: { parts: [{ inlineData: { data: '', mimeType: 'audio/wav' } }] } }] }); } });
  assert.equal(body.contents[0].parts[0].text, '现在就联系');
});

test('a usable plan passes; each known failure is caught', () => {
  assert.deepEqual(planProblems(plan(), ''), []);
  const broken = (change) => { const value = plan(); change(value); return planProblems(value, '价格 88').join(';'); };
  assert.match(broken((v) => { v.segments[0] = segment('现在点下方发消息给我们。', ['现在点下方', '发消息给我们']); }), /contact requests/);
  assert.match(broken((v) => { v.segments[0].line = '广'.repeat(37); }), /1 to 36/);
  assert.match(broken((v) => { v.segments[0].beats.pop(); }), /joined must equal/);
  assert.match(broken((v) => { v.cover.sub = '保证有客人'; }), /no guarantees/);
  assert.match(broken((v) => { v.cover.sub = '首次只要 99'; }), /numbers not in the brief: 99/);
  assert.equal(broken((v) => { v.cover.sub = '首次只要 88'; }), '');
  assert.match(broken((v) => { v.segments[1].beats[1].visual.id = 'b9'; }), /b9 is not defined/);
});

test('an invalid plan is repaired once, then refused', async () => {
  let asks = 0;
  const bad = { ...plan(), cta: {} };
  assert.equal((await makePlan({ brief: '' }, { ask: async () => { asks += 1; return asks === 1 ? bad : plan(); } })).cta.button, 'WhatsApp 我们');
  await assert.rejects(makePlan({ brief: '' }, { ask: async () => bad }), /viral_plan_invalid/);
});

test('line length sets the clip length and the brand reading is spelled out', () => {
  assert.equal(secondsFor('一'.repeat(36)), 9);
  assert.equal(secondsFor('老板'), 4);
  assert.match(presenterPrompt(plan(), plan().segments[2], false), /reference image.*pronounced clearly as "lu lian"/s);
});

test('a misread brand or a cut-off line is refused; homophones are not', () => {
  const [, , third] = plan().segments;
  assert.equal(speechProblem(plan(), third, { language: 'cmn', text: '这是我们录脸的广告员工', pinyin: 'zhe shi wo men lù lián de guang gao yuan gong' }), null);
  assert.equal(speechProblem(plan(), third, { language: 'cmn', text: '这是我们雇一的广告员工', pinyin: 'zhe shi wo men gu yi de guang gao yuan gong' }), 'brand_mispronounced');
  assert.equal(speechProblem(plan(), third, { language: 'cmn', text: '这是我们', pinyin: 'zhe shi wo men' }), 'line_not_spoken');
  assert.equal(speechProblem(plan(), third, { language: 'yue', text: '这是我们鹿联的广告员工', pinyin: 'lu lian' }), 'wrong_language');
});

const phrasesFor = (item) => { let at = 0; return item.beats.map((beat) => { const start = at; at += beat.text.length * 0.2; return { text: beat.text, start, end: at }; }); };

test('beats follow the spoken timing without gaps and the cover opens the film', () => {
  const value = plan();
  const takes = value.segments.map((item) => ({ beats: beatTimes(item.beats, phrasesFor(item)) }));
  const { cuts, captions, ctaStart, total } = buildTimeline(value, takes, 3);
  assert.equal(cuts[0].visual.kind, 'cover');
  assert.equal(cuts[0].start, 0);
  assert.equal(cuts.at(-1).visual.kind, 'end');
  for (let index = 1; index < cuts.length; index += 1) assert.ok(Math.abs(cuts[index].start - cuts[index - 1].end) < 1e-6, `gap before cut ${index}`);
  assert.equal(captions.length, 6);
  assert.ok(ctaStart < total);
});

test('customer text can not inject caption commands', () => {
  assert.equal(assText('{\\pos(0,0)}你好\n世界'), 'pos(0,0)你好 世界');
  const sheet = createSheet();
  sheet.text(0, 1, 1, 1, '{\\fs900}坏');
  assert.ok(!sheet.toString().includes('\\fs900'));
});

test('the shot budget stops spending and unknown cost is never zero', () => {
  const ledger = createLedger({ GEMINI_VIDEO_MAX_SECONDS: '10' });
  ledger.reserve(8);
  assert.throws(() => ledger.reserve(3), /budget/);
  ledger.record({ seconds: 8, videoTokens: 46336 });
  assert.equal(ledger.summary().videoCostUsd, null);
  const priced = createLedger({ GEMINI_VIDEO_USD_PER_MILLION_TOKENS: '10' });
  priced.record({ seconds: 8, videoTokens: 50000 });
  assert.equal(priced.summary().videoCostUsd, 0.5);
  priced.record({ seconds: 3, videoTokens: null });
  assert.equal(priced.summary().videoCostUsd, null);
});

function fakes(overrides = {}) {
  const shots = [];
  const value = plan();
  const api = {
    makePlan: async () => value,
    generateShot: async (request) => { shots.push(request); return { data: Buffer.from(request.prompt), interactionId: `i${shots.length}`, videoTokens: 1000, seconds: request.seconds }; },
    listen: async ({ media }) => {
      const heard = value.segments.find((item) => media.data.toString().includes(item.line));
      return heard ? { language: 'cmn', text: heard.line, pinyin: 'lu lian', phrases: phrasesFor(heard) } : { language: 'cmn', text: value.cta.spoken, phrases: [{ text: value.cta.spoken, start: 0, end: 3 }] };
    },
    speak: async () => ({ data: Buffer.from('wav'), type: 'audio/wav' }),
    composeMusic: async () => ({ data: Buffer.from('mp3'), type: 'audio/mpeg' }),
    still: async (_file, output) => { await (await import('node:fs/promises')).writeFile(output, 'jpg'); },
    composeAd: async (input) => ({ data: Buffer.from('film'), seconds: 24, cuts: 18, input }),
    ...overrides,
  };
  return { api, shots };
}

test('a whole job shoots every scene once with one presenter', async () => {
  const { api, shots } = fakes();
  const result = await renderFullVideo({ id: 'test-whole', brief: '' }, [], undefined, { mediaEnv: env, api });
  assert.equal(result.data.toString(), 'film');
  assert.equal(shots.length, 6); // 3 lines, 1 cover, 2 scenes
  assert.equal(shots.filter((shot) => shot.referenceImage).length, 3);
  assert.equal(result.mediaGeneration.videoTokens, 6000);
  assert.equal(result.mediaGeneration.shots.length, 6);
});

test('sound is ready before anything expensive is shot', async () => {
  let tries = 0;
  const down = fakes({ composeMusic: async () => { tries += 1; throw new Error('gemini_no_music'); } });
  await assert.rejects(renderFullVideo({ id: 'test-music', brief: '' }, [], undefined, { mediaEnv: env, api: down.api }), /gemini_no_music/);
  assert.equal(tries, 3);
  assert.equal(down.shots.length, 0);
  let once = 0;
  const flaky = fakes({ composeMusic: async () => { once += 1; if (once === 1) throw new Error('gemini_no_music'); return { data: Buffer.from('mp3'), type: 'audio/mpeg' }; } });
  await renderFullVideo({ id: 'test-flaky', brief: '' }, [], undefined, { mediaEnv: env, api: flaky.api });
  assert.equal(flaky.shots.length, 6);
});

test('a bad take is shot once more and then the job fails openly', async () => {
  let presenter = 0;
  const { api } = fakes({ listen: async ({ media }) => { if (media.type === 'audio/wav') return { text: '现在', phrases: [{ start: 0, end: 1 }] }; presenter += 1; return { language: 'cmn', text: '别的话', pinyin: '', phrases: [] }; } });
  await assert.rejects(renderFullVideo({ id: 'test-bad', brief: '' }, [], undefined, { mediaEnv: env, api }), /viral_presenter_line_not_spoken/);
  assert.equal(presenter, 2);
});

test('a refused scene falls back to the presenter; a billing error does not', async () => {
  const base = fakes();
  const refuse = (code) => fakes({ generateShot: async (request) => { if (request.prompt.includes('empty salon')) throw new Error(code); return base.api.generateShot(request); } }).api;
  let broll;
  const api = { ...refuse('gemini_content_blocked'), composeAd: async (input) => { broll = Object.keys(input.broll); return { data: Buffer.from('x'), seconds: 20, cuts: 9 }; } };
  await renderFullVideo({ id: 'test-refused', brief: '' }, [], undefined, { mediaEnv: env, api });
  assert.deepEqual(broll, ['b2']);
  await assert.rejects(renderFullVideo({ id: 'test-billing', brief: '' }, [], undefined, { mediaEnv: env, api: refuse('gemini_billing') }), /gemini_billing/);
});

test('the engine is off unless the switch, the key, the mode and Mandarin all match', () => {
  const job = { workflow_mode: 'ai_hybrid', brief: '【本次制作需求】\n语言：普通话' };
  assert.equal(fullVideoEnabled({ GEMINI_API_KEY: KEY }), false);
  assert.equal(fullVideoFor(job, {}), false);
  assert.equal(fullVideoFor(job, env), true);
  assert.equal(fullVideoFor({ ...job, workflow_mode: 'remix' }, env), false);
  assert.equal(fullVideoFor({ ...job, brief: '【本次制作需求】\n语言：粤语' }, env), false);
});
