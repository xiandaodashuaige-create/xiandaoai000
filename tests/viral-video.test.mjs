import test from 'node:test';
import assert from 'node:assert/strict';
import { generateShot, geminiErrorCode, speak } from '../api/_gemini-media.mjs';
import { tidyPlan, alignBeats, wordEdges, beatTimes, makePlan, planProblems, presenterPrompt, secondsFor, speechProblem } from '../api/_viral-plan.mjs';
import sharp from 'sharp';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assText, buildTimeline, cutOut, createSheet } from '../api/_viral-compose.mjs';
import { createLedger, fullVideoEnabled, renderFullVideo } from '../api/_viral-video.mjs';
import { fullVideoFor } from '../api/video-worker.mjs';

const P = { kind: 'presenter' };
const segment = (line, texts, visual = P) => ({ setting: 'salon', mood: 'warm', line, beats: texts.map((text, index) => ({ text, big: null, visual: index ? visual : P })) });
const plan = () => ({
  offerType: 'service', people: 'Malaysian Chinese women',
  brand: { name: '鹿联', say: 'lu lian' }, presenter: 'woman in a blue blazer', topLine: ['美容院老板', '有帮手'],
  cover: { line1: '美容院老板', line2: '广告交给我', sub: '你只管做好服务' },
  segments: [
    segment('老板们，店里客人少的时候，先别急着降价做活动。', ['老板们', '店里客人少的时候', '先别急着降价做活动']),
    segment('很多店不是手艺不好，是附近的人还不知道有你。', ['很多店不是手艺不好', '是附近的人还不知道有你'], { kind: 'broll', id: 'b1' }),
    segment('这是我们鹿联的团队，帮你把广告一步一步做起来。', ['这是我们鹿联的团队', '帮你把广告', '一步一步做起来'], { kind: 'broll', id: 'b2' }),
    segment('你把时间留给客人，写广告回消息的事有人帮忙。', ['你把时间留给客人', '写广告回消息的事', '有人帮忙'], { kind: 'broll', id: 'b3' }),
  ],
  broll: { b1: 'empty salon', b2: 'team at work', b3: 'busy salon' },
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
  assert.equal(geminiErrorCode(429, 'GenerateRequestsPerDayPerProjectPerModel'), 'gemini_daily_limit');
  assert.equal(geminiErrorCode(429, 'You exceeded your current quota, please check your plan and billing details.'), 'gemini_rate_limited');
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
  assert.match(broken((v) => { v.segments[0] = segment('老板想了解更多的话，现在点下方按钮发消息给我们。', ['老板想了解更多的话', '现在点下方按钮', '发消息给我们']); }), /contact requests/);
  assert.match(broken((v) => { v.segments[0].line = '广'.repeat(37); }), /20 to 36/);
  assert.match(broken((v) => { v.segments[0].beats.pop(); }), /joined must equal/);
  assert.match(broken((v) => { v.cover.sub = '保证有客人'; }), /no guarantees/);
  assert.match(broken((v) => { v.cover.badge = '名额有限'; }), /brief does not use: 名额有限/);
  const promised = plan();
  promised.cover.badge = '名额有限';
  assert.deepEqual(planProblems(promised, '首批名额有限'), []);
  assert.match(broken((v) => { v.segments[0].line = '老板们店里客人少的时候先别急着降价做活动'; }), /every line needs commas/);
  assert.match(broken((v) => { v.cover.sub = '首次 99'; }), /numbers not in the brief: 99/);
  assert.equal(broken((v) => { v.cover.sub = '首次 88'; }), '');
  assert.match(broken((v) => { v.segments[1].beats[1].visual.id = 'b9'; }), /b9 is not defined/);
  assert.match(broken((v) => { v.segments[1].beats[0].big = ['手艺', '零负担']; }), /big must split/);
  assert.match(broken((v) => { v.segments[1].beats[1].visual = { kind: 'card', title: '困扰', lines: ['a'] }; }), /only for software/);
  assert.match(broken((v) => { v.cta.line1 = '轻羽美睫 定制设计'; }), /cta.line1/);
});

test('a broken or invented plan is repaired, then refused', async () => {
  const bad = { ...plan(), cta: {} };
  const answer = (first) => { let asks = 0; return async ({ prompt }) => { if (prompt.startsWith('You check')) return { unsupported: [] }; asks += 1; return asks === 1 ? first : plan(); }; };
  assert.equal((await makePlan({ brief: '' }, { ask: answer(bad) })).cta.button, 'WhatsApp 我们');
  let reviews = 0;
  let repair = '';
  await makePlan({ brief: '' }, { ask: async ({ prompt }) => { if (prompt.startsWith('You check')) { reviews += 1; return { unsupported: reviews === 1 ? [{ text: '多睡半小时' }] : [] }; } repair = prompt; return plan(); } });
  assert.match(repair, /not supported by the brief.*多睡半小时/s);
  await assert.rejects(makePlan({ brief: '' }, { ask: async () => bad }), /viral_plan_invalid/);
});

test('line length sets the clip length and the brand reading is spelled out', () => {
  assert.equal(secondsFor('一'.repeat(36)), 9);
  assert.equal(secondsFor('老板'), 4);
  assert.match(presenterPrompt(plan(), plan().segments[2], false), /reference image.*pronounced clearly as "lu lian"/s);
});

test('a misread brand or a cut-off line is refused; homophones are not', () => {
  const [, , third] = plan().segments;
  assert.equal(speechProblem(plan(), third, { language: 'cmn', text: third.line.replace('鹿联', '录脸'), pinyin: 'zhe shi wo men lù lián de tuan dui' }), null);
  assert.equal(speechProblem(plan(), third, { language: 'cmn', text: third.line.replace('鹿联', '雇一'), pinyin: 'zhe shi wo men gu yi de tuan dui' }), 'brand_mispronounced');
  assert.equal(speechProblem(plan(), third, { language: 'cmn', text: '这是我们', pinyin: 'zhe shi wo men' }), 'line_not_spoken');
  assert.equal(speechProblem(plan(), third, { language: 'yue', text: third.line, pinyin: 'lu lian' }), 'wrong_language');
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
  assert.equal(captions.length, 11);
  assert.ok(cuts[0].end <= 1.1 + 1e-9, 'the poster is a flash');
  assert.ok(ctaStart < total);
});

test('the presenter is cut out of any even green, and only out of green', async () => {
  const picture = (color) => sharp({ create: { width: 200, height: 300, channels: 3, background: color } }).composite([{ input: { create: { width: 90, height: 200, channels: 3, background: '#2450a8' } }, left: 55, top: 100 }]).png().toBuffer();
  for (const green of ['#00ff00', '#2f8f45']) {
    const { data, info } = await sharp(await cutOut(await picture(green))).raw().toBuffer({ resolveWithObject: true });
    assert.equal(data[3], 0, `backdrop ${green} removed`);
    assert.equal(data[(200 * info.width + 100) * 4 + 3], 255, 'person kept');
  }
  assert.equal(await cutOut(await picture('#8a8a8a')), null);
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
  assert.equal(shots.length, 8); // 4 lines, 1 cover, 3 scenes
  assert.equal(shots.filter((shot) => shot.referenceImage).length, 4);
  assert.equal(result.mediaGeneration.videoTokens, 8000);
  assert.equal(result.mediaGeneration.shots.length, 8);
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
  assert.equal(flaky.shots.length, 8);
});

test('a bad take is shot once more and then the job fails openly', async () => {
  let presenter = 0;
  const { api } = fakes({ listen: async ({ media }) => { if (media.type === 'audio/wav') return { text: '现在', phrases: [{ start: 0, end: 1 }] }; presenter += 1; return { language: 'cmn', text: '别的话', pinyin: '', phrases: [] }; } });
  await assert.rejects(renderFullVideo({ id: 'test-bad', brief: '' }, [], undefined, { mediaEnv: env, api }), /viral_presenter_line_not_spoken/);
  assert.equal(presenter, 2);
});

test('a per-minute limit waits and goes on; the daily limit stops at once', async () => {
  const waits = [];
  const limited = (code, times) => { const base = fakes(); let left = times; return { ...base.api, generateShot: async (request) => { if (left > 0) { left -= 1; throw new Error(code); } return base.api.generateShot(request); } }; };
  await renderFullVideo({ id: 'test-minute', brief: '' }, [], undefined, { mediaEnv: env, api: limited('gemini_rate_limited', 2), pause: async (ms) => { waits.push(ms); } });
  assert.deepEqual(waits, [20000, 40000]);
  await assert.rejects(renderFullVideo({ id: 'test-day', brief: '' }, [], undefined, { mediaEnv: env, api: limited('gemini_daily_limit', 1), pause: async () => assert.fail('must not wait') }), /gemini_daily_limit/);
});

test('a refused scene falls back to the presenter; a billing error does not', async () => {
  const base = fakes();
  const refuse = (code) => fakes({ generateShot: async (request) => { if (request.prompt.includes('empty salon')) throw new Error(code); return base.api.generateShot(request); } }).api;
  let broll;
  const api = { ...refuse('gemini_content_blocked'), composeAd: async (input) => { broll = Object.keys(input.broll); return { data: Buffer.from('x'), seconds: 20, cuts: 9 }; } };
  await renderFullVideo({ id: 'test-refused', brief: '' }, [], undefined, { mediaEnv: env, api });
  assert.deepEqual(broll.sort(), ['b2', 'b3']);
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

test('cuts never split a word or the brand name', () => {
  const line = '轻羽美睫主打轻盈自然款，现在上班省心多了。';
  const fixed = alignBeats({ brand: { name: '轻羽美睫' }, segments: [{ line, beats: [
    { text: '轻羽美', big: null, visual: { kind: 'presenter' } },
    { text: '睫主打轻盈自然款', big: ['睫主打', '轻盈自然款'], visual: { kind: 'broll', id: 'b1' } },
    { text: '现在上', big: null, visual: { kind: 'presenter' } },
    { text: '班省心多了', big: ['班省心', '多了'], visual: { kind: 'presenter' } },
  ] }] }).segments[0].beats;
  assert.equal(fixed.map((beat) => beat.text).join(''), '轻羽美睫主打轻盈自然款现在上班省心多了');
  assert.equal(fixed[0].text, '轻羽美睫');
  assert.ok(fixed.some((beat) => beat.text.endsWith('现在上班') || beat.text.startsWith('上班')));
  const edges = new Set(wordEdges(line, '轻羽美睫'));
  let at = 0;
  for (const beat of fixed) {
    if (beat.big) { assert.equal(beat.big.join(''), beat.text); assert.ok(edges.has(at + beat.big[0].length)); }
    at += beat.text.length;
    assert.ok(edges.has(at));
  }
});

test('a shorter spoken line can be required', () => {
  const longest = Math.max(...plan().segments.map((segment) => segment.line.replace(/[^\p{L}\p{N}]/gu, '').length));
  assert.deepEqual(planProblems(plan(), '', longest).filter((item) => /\.line/.test(item)), []);
  assert.ok(planProblems(plan(), '', longest - 1).some((item) => /\.line/.test(item)));
});

test('slips that need no judgement are fixed without asking the writer again', async () => {
  const P = () => ({ kind: 'presenter' });
  const line = '上班族姐妹，早上化眼妆总是手忙脚乱，别再硬撑了。';
  const scene = (id) => ({ kind: 'broll', id });
  const fixed = tidyPlan({ brand: { name: 'x' }, broll: { b1: 'a', b2: 'b', b3: 'c', b4: 'never used' }, segments: [
    { line, beats: [{ text: '上班族姐妹早上化眼妆总是手忙脚乱', big: ['wrong', 'words'], visual: scene('b1') }, { text: '别再硬撑了', big: ['乱', '写'], visual: P() }] },
    { line: '一二三', beats: [{ text: '一二三', visual: scene('b1') }] },
    { line: '四五六', beats: [{ text: '四五六', visual: scene('b2') }] },
    { line: '七八九', beats: [{ text: '七八九', visual: scene('b3') }] },
  ] });
  const beats = fixed.segments[0].beats;
  assert.equal(beats.map((beat) => beat.text).join(''), '上班族姐妹早上化眼妆总是手忙脚乱别再硬撑了');
  assert.ok(beats.every((beat) => beat.text.length <= 12 && !beat.big));
  assert.equal(fixed.segments[1].beats[0].visual.kind, 'presenter');
  assert.deepEqual(Object.keys(fixed.broll), ['b1', 'b2', 'b3']);
});

test('the contact button never carries a note about who the ad is for', async () => {
  const subOf = (sub) => tidyPlan({ ...plan(), cta: { spoken: '有问题先问我们', button: 'WhatsApp', sub } }).cta.sub;
  for (const viewer of ['马来西亚美容院老板娘', '新加坡美容院老板', '给上班族看', '本地年轻女性']) assert.equal(subOf(viewer), '');
  for (const help of ['先问清楚再决定', '老板娘先来问问', 'WhatsApp 问我们', '']) assert.equal(subOf(help), help);
  // The plan that is filmed is the tidied one, and the writer is told as well.
  let prompt = '';
  const made = await makePlan({ brief: `目标人群：马来西亚美容院老板娘\n${JSON.stringify(plan())}` }, {
    ask: async (request) => {
      if (!request.prompt.startsWith('You are the creative director')) return { unsupported: [] };
      prompt = request.prompt;
      return { ...plan(), cta: { ...plan().cta, sub: '马来西亚美容院老板娘' } };
    },
  });
  assert.equal((made.plan ?? made).cta.sub, '');
  assert.match(prompt, /never says who the ad is for/);
});

test('a presenter cut off by the edge of the still runs off the cover, and her head stays below the headline', async () => {
  const { coverBase } = await import('../api/_viral-compose.mjs');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cover-'));
  const still = path.join(dir, 'cut.png');
  const body = await sharp({ create: { width: 700, height: 1500, channels: 4, background: { r: 20, g: 60, b: 200, alpha: 1 } } }).png().toBuffer();
  const pixel = async (x, y) => { const { data } = await sharp(path.join(dir, 'out.png')).extract({ left: x, top: y, width: 1, height: 1 }).removeAlpha().raw().toBuffer({ resolveWithObject: true }); return data[2] > 150 && data[0] < 60; };
  await sharp({ create: { width: 1080, height: 1920, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([{ input: body, left: 380, top: 420 }]).png().toFile(still);
  await coverBase(still, path.join(dir, 'out.png'), still);
  assert.equal(await pixel(1079, 1500), true, 'no straight edge inside the poster');
  await sharp({ create: { width: 700, height: 1920, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([{ input: body, left: 0, top: 420 }]).png().toFile(still);
  await coverBase(still, path.join(dir, 'out.png'), still);
  assert.equal(await pixel(0, 1500) && await pixel(1079, 1500), true);
  assert.equal(await pixel(540, 500), false, 'the headline keeps its place');
});
