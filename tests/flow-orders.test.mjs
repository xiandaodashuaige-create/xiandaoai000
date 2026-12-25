import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import ffmpegPath from 'ffmpeg-static';
import { spawnSync } from 'node:child_process';
import { makePlan, mergeRevision, planProblems, revisePlan } from '../api/_viral-plan.mjs';
import { flowVideo, likeText, presenterText } from '../worker/flow/studio5.mjs';
import { customerKey, memoryOf } from '../worker/flow/customer.mjs';
import { givenFor, inventoryOf, itemOf, marketOf, orOwnTake, orderToJob, ownWords, premiumOf, serve, stageOf, system, timesOf, workerName } from '../worker/flow/flow-worker.mjs';
import { startFile } from '../worker/flow/install.mjs';

const { plan: approved, brief } = JSON.parse(await readFile(new URL('../worker/flow/examples/lash.json', import.meta.url), 'utf8'));
const temp = () => mkdtemp(path.join(os.tmpdir(), 'orders-'));
const newLine = '睫毛膏总是晕开，想做嫁接，又怕看起来太浓，眼睛会不舒服。';
const answer = (request) => {
  const plan = structuredClone(approved);
  if (request === 'cover') { plan.cover.line1 = '上班也美'; plan.segments[2].line = '模型顺手改坏的一句，不应该被采用，因为没有点名。'; return { understood: '封面大字改成「上班也美」', parts: ['cover'], plan, lasting: [] }; }
  plan.segments[1] = { ...plan.segments[1], line: newLine, beats: newLine.split(/[，。]/).filter(Boolean).map((text) => ({ text, big: null, visual: { kind: 'presenter' } })) };
  return { understood: '第二句换个说法', parts: ['segments[1]'], plan, lasting: ['不要太浓的妆'] };
};
const ask = (request) => async ({ prompt }) => (prompt.includes('INVENTED FACTS') ? { unsupported: [] } : answer(request));

test('a change touches only the parts it names', async () => {
  const cover = await revisePlan({ plan: approved, request: '封面字改一下', brief }, { ask: ask('cover'), maxLineChars: 28 });
  assert.equal(cover.plan.cover.line1, '上班也美');
  assert.deepEqual(cover.plan.segments.map((one) => one.line), approved.segments.map((one) => one.line));
  const merged = mergeRevision(approved, { ...approved, presenter: 'someone else' }, ['cta']);
  assert.equal(merged.presenter, approved.presenter);
  await assert.rejects(revisePlan({ plan: approved, request: 'x', brief }, { ask: async () => ({ parts: ['everything'], plan: approved }) }), /viral_revision_invalid/);
});
test('style, preferences and shop photos reach the writer, and the presenter speaks in that style', async () => {
  const prompts = [];
  await makePlan({ brief, style: 'calm', preferences: ['不要太浓的妆'], photos: { device: 'white round lamp' } }, { maxLineChars: 28, ask: async ({ prompt }) => { prompts.push(prompt); return prompt.includes('INVENTED FACTS') ? { unsupported: [] } : structuredClone(approved); } });
  assert.match(prompts[0], /chose style: calm/);
  assert.match(prompts[0], /不要太浓的妆/);
  assert.match(prompts[0], /white round lamp/);
  assert.match(presenterText({ ...approved, style: 'calm' }, approved.segments[0]), /像跟朋友聊天/);
  assert.match(presenterText(approved, approved.segments[0]), /像带货主播/);
});

const make = (args) => { const done = spawnSync(ffmpegPath, ['-y', '-v', 'error', ...args]); assert.equal(done.status, 0, String(done.stderr)); };
test('changing the cover films nothing, changing one line films that line with the same person', { timeout: 400_000 }, async () => {
  const root = await temp();
  const talk = path.join(root, 'talk.mp4');
  make(['-f', 'lavfi', '-i', 'color=c=0x808080:s=180x320:r=30:d=4', '-f', 'lavfi', '-i', "sine=f=440:d=4,volume='if(between(t,1.2,1.6)+between(t,2.3,2.7)+gt(t,3.6),0,1)':eval=frame", '-shortest', talk]);
  make(['-f', 'lavfi', '-i', 'sine=f=440:d=1', path.join(root, 'voice.wav')]);
  const shots = [];
  let ready = 0;
  const tools = (request) => ({
    ask: ask(request), lanes: 3, mayUpload: true, score: async () => 0.95, music: async () => path.join(root, 'voice.wav'),
    voice: async (_text, output) => writeFile(output, await readFile(path.join(root, 'voice.wav'))),
    ready: async () => { ready += 1; return []; },
    shoot: async (prompt, _folder, options) => {
      const id = shots.push({ prompt, ...options });
      const file = path.join(root, `shot-${id}.mp4`);
      await writeFile(file, Buffer.concat([await readFile(talk), Buffer.from(`\0\0\0\x0cfree${String(id).padStart(4, '0')}`, 'latin1')]));
      return { status: 'DONE', file, chatUrl: 'chat-of-host', owner: 'me', approvals: [{ points: 5 }] };
    },
  });
  const quiet = { log: () => {} };
  const base = { brief, customer: 'one' };
  const first = path.join(root, 'v1');
  const v1 = await flowVideo({ ...base, plan: approved }, first, tools(), quiet);
  assert.equal(v1.status, 'DONE', v1.error);
  const filmed = shots.length;
  // Lines 2 to 4 are filmed side by side from her picture, each in its own project.
  const beside = shots.filter((shot) => shot.images);
  assert.equal(beside.length, 3);
  assert.equal(new Set(beside.map((shot) => shot.lane)).size, 3);
  assert.ok(beside.every((shot) => shot.images[0].endsWith('host.jpg') && !shot.chatUrl));
  assert.equal(filmed, 4 + Object.keys(approved.broll).length, 'the cover is a still of her, not a clip');

  const v2 = await flowVideo({ ...base, previous: first, revision: '封面字改一下' }, path.join(root, 'v2'), tools('cover'), quiet);
  assert.equal(v2.status, 'DONE', v2.error);
  assert.equal(shots.length, filmed, 'no camera for a cover change');
  assert.equal(v2.totalPoints, 0);
  assert.equal(ready, 1, 'Flow is not even opened');
  assert.match(v2.understood, /上班也美/);

  const v3 = await flowVideo({ ...base, previous: path.join(root, 'v2'), revision: '第二句太硬' }, path.join(root, 'v3'), tools('line'), quiet);
  assert.equal(v3.status, 'DONE', v3.error);
  assert.equal(shots.length, filmed + 1, 'only the changed line');
  assert.equal(shots.at(-1).prompt, likeText(approved, { ...approved.segments[1], line: newLine }));
  assert.ok(shots.at(-1).images[0].endsWith('host.jpg') && !shots.at(-1).chatUrl, 'the same person, from her picture');
  assert.equal(v3.totalPoints, 5);
  assert.deepEqual(v3.lasting, ['不要太浓的妆']);

  // The next film of a customer with a known presenter: every line starts from her picture at once.
  const known = shots.length;
  const next = await flowVideo({ ...base, plan: approved, host: { picture: path.join(first, 'host.jpg'), presenter: approved.presenter } }, path.join(root, 'v5'), tools(), quiet);
  assert.equal(next.status, 'DONE', next.error);
  assert.equal(shots.slice(known).filter((shot) => shot.images).length, 4);
  assert.equal(shots.length, known + filmed);
  shots.length = known;
  // A line that Flow takes away is filmed again from her picture, not strung onto another clip.
  let taken = 0;
  const flaky = tools();
  const steady = flaky.shoot;
  flaky.shoot = async (prompt, folder, options) => {
    if (options.images && prompt.includes(approved.segments[2].line) && !taken) { taken += 1; shots.push({ prompt, ...options }); return { status: 'ERROR', error: { code: 'DELETED', message: 'Flow took the clip away' }, approvals: [{ points: 24 }] }; }
    return steady(prompt, folder, options);
  };
  const again = await flowVideo({ ...base, plan: approved, host: { picture: path.join(first, 'host.jpg'), presenter: approved.presenter } }, path.join(root, 'v5c'), flaky, quiet);
  assert.equal(again.status, 'DONE', again.error);
  assert.deepEqual(shots.slice(known).filter((shot) => shot.prompt.includes(approved.segments[2].line)).map((shot) => [Boolean(shot.images), Boolean(shot.chatUrl)]), [[true, false], [true, false]]);
  shots.length = known;
  // Another presenter asked for: her own first line comes first, then the rest side by side.
  await flowVideo({ ...base, plan: approved, host: { picture: path.join(first, 'host.jpg'), presenter: 'someone else' } }, path.join(root, 'v6'), tools(), quiet);
  assert.equal(shots.slice(known).filter((shot) => shot.images).length, 3);
  shots.length = known;

  const theirs = await flowVideo({ ...base, customer: 'two', previous: first, revision: '封面字改一下' }, path.join(root, 'v4'), tools('cover'), quiet);
  assert.equal(theirs.error, 'previous_film_of_another_customer');
  assert.equal(shots.length, filmed + 1);
});

test('customers are told apart, and one memory is never read for another', async () => {
  assert.notEqual(customerKey('a-b', 'c'), customerKey('a', 'b-c'));
  for (const [tenant, project] of [['', 'p'], ['t', null], ['../x', 'p'], ['a/b', 'p'], ['a b', 'p']]) assert.throws(() => customerKey(tenant, project), /customer_not_identified/);
  const root = await temp();
  const one = memoryOf(root, customerKey('t1', 'p1'));
  const two = memoryOf(root, customerKey('t1', 'p2'));
  await one.remember({ job: 'j1', folder: '/f1', plan: approved, points: 116, lasting: ['不要太浓的妆'], request: '太浓了' });
  assert.ok((await one.preferences()).includes('不要太浓的妆'));
  assert.ok((await one.preferences()).some((line) => line.includes(approved.segments[0].line)));
  assert.deepEqual(await two.preferences(), []);
  assert.equal(await two.film('j1'), null, "another project's film can not be the base of a change");
  await writeFile(path.join(root, `${customerKey('t1', 'p2')}.json`), await readFile(path.join(root, `${customerKey('t1', 'p1')}.json`)));
  await assert.rejects(two.read(), /memory_of_another_customer/);
});

const order = (id, more = {}) => ({ id: `${id}0000000-0000-4000-8000-000000000000`, brief, external_tenant_id: 'tenant-1', external_project_id: 'project-1', version_number: 1, ...more });
test('an order is filmed, delivered with its real cost, remembered, and a change starts from it', async () => {
  const root = await temp();
  const calls = [];
  const api = { seal: async (...a) => { calls.push(['seal', ...a]); }, beat: async (...a) => { calls.push(['beat', ...a]); }, update: async (id, value) => { calls.push(['update', id, value]); }, upload: async (id, file) => { calls.push(['upload', id, file]); return `jobs/${id}/film.mp4`; } };
  const jobs = [];
  const film = (outcome) => async (jobFile, folder) => {
    jobs.push(JSON.parse(await readFile(jobFile, 'utf8')));
    await writeFile(path.join(folder, 'plan.json'), JSON.stringify(approved));
    await writeFile(path.join(folder, 'final.mp4'), `film ${jobs.length}`);
    await writeFile(path.join(folder, 'manifest.json'), JSON.stringify({ status: 'DONE', deliverable: path.join(folder, 'final.mp4'), totalPoints: 116, usage: { flowPoints: 116, aliyunSeconds: 0 }, lasting: ['不要太浓的妆'], ...outcome }));
  };
  const settings = { api, results: path.join(root, 'results'), memories: path.join(root, 'memories') };
  assert.equal(await serve(order(1), { ...settings, film: film() }), false);
  const done = calls.findLast(([name]) => name === 'update')[2];
  assert.equal(done.status, 'completed');
  assert.deepEqual(done.files[0].usage, { flowPoints: 116, aliyunSeconds: 0 });
  assert.equal(done.files[0].tier, 'lite');
  // The checksum of the real file is on the order before it is called finished.
  assert.deepEqual(calls.filter(([name]) => name !== 'beat').map(([name]) => name), ['upload', 'seal', 'update']);
  assert.deepEqual(calls.find(([name]) => name === 'seal').slice(1), [order(1).id, createHash('sha256').update('film 1').digest('hex')]);
  assert.ok(existsSync(path.join(root, 'results', order(1).id, 'DELIVERED')));

  await serve(order(2, { parent_job_id: order(1).id, revision_prompt: '第二句太硬', version_number: 2 }), { ...settings, film: film() });
  assert.equal(jobs[1].revision, '第二句太硬');
  assert.equal(calls.findLast(([name]) => name === 'seal')[2], createHash('sha256').update('film 2').digest('hex'), 'a changed film too');
  assert.equal(jobs[1].previous, path.join(root, 'results', order(1).id));
  assert.ok(jobs[1].preferences.includes('不要太浓的妆'));
  // The same parent named by another shop gives a new film from its own brief, nothing of the first.
  await serve(order(3, { external_project_id: 'project-2', parent_job_id: order(1).id, revision_prompt: '改一下' }), { ...settings, film: film() });
  assert.equal(jobs[2].previous, undefined);
  assert.deepEqual(jobs[2].preferences, []);
  assert.match(jobs[2].brief, /改一下/);

  assert.equal(await serve(order(4), { ...settings, film: film({ status: 'FAILED', error: 'flow_account_not_logged_in' }) }), true, 'asks for a sign-in');
  await assert.rejects(serve(order(5), { ...settings, film: film({ status: 'FAILED', error: 'x' }) }), /出片失败/);
  await assert.rejects(serve(order(6, { external_tenant_id: null }), { ...settings, film: film() }), /customer_not_identified/);
  await assert.rejects(serve({ ...order(7), id: '../../x' }, { ...settings, film: film() }), /order_id_invalid/);
});
test('a checksum that can not be written is tried again; the film is neither finished nor filmed twice', async () => {
  const root = await temp();
  const run = async (id, faults) => {
    const seen = { filmed: 0, sealed: 0, waits: [], updates: [] };
    const settings = {
      results: path.join(root, 'results'), memories: path.join(root, 'memories'), wait: async (ms) => { seen.waits.push(ms); },
      api: { beat: async () => {}, upload: async () => 'x.mp4', update: async (_id, value) => { seen.updates.push(value.status); }, seal: async () => { seen.sealed += 1; const fault = faults.shift(); if (fault) throw new Error(fault); } },
      film: async (_job, folder) => { seen.filmed += 1; await writeFile(path.join(folder, 'final.mp4'), 'film'); await writeFile(path.join(folder, 'manifest.json'), JSON.stringify({ status: 'DONE', deliverable: path.join(folder, 'final.mp4'), totalPoints: 45 })); },
    };
    return { seen, settings, end: await serve(order(id), settings).catch((error) => error) };
  };
  const short = await run(1, ['seal 503', 'fetch failed']);
  assert.equal(short.end, false);
  assert.deepEqual(short.seen, { filmed: 1, sealed: 3, waits: [5000, 20000], updates: ['completed'] });
  const long = await run(2, Array(5).fill('seal 503'));
  assert.match(long.end.message, /503/);
  assert.deepEqual([long.seen.filmed, long.seen.updates], [1, []]);
  assert.equal(await serve(order(2), long.settings), false, 'taken up again later');
  assert.deepEqual([long.seen.filmed, long.seen.updates], [1, ['completed']], 'without filming again');
  const lost = await run(3, ['job_not_claimed_by_worker']);
  assert.deepEqual([lost.end.message, lost.seen.sealed, lost.seen.updates], ['job_not_claimed_by_worker', 1, []]);
});

test('every order is Lite, up to 80 points; only one the system marks premium uses the original', async () => {
  const memory = { film: async () => null, preferences: async () => [], shop: async () => [], host: async () => null };
  const job = async (text) => { const { presenterTier, maxPoints } = await orderToJob(order(1, { brief: text }), memory, 't'); return [presenterTier, maxPoints]; };
  assert.deepEqual(await job(brief), ['lite', 80]);
  assert.deepEqual(await job('产品：高级美甲，premium 精品\n【生成方式】flow'), ['lite', 80]);
  assert.deepEqual(await job('产品：美甲\n【生成方式】flow tier=premium'), ['original', 200]);
  assert.equal(premiumOf('tier=premium'), false, 'a customer saying it is not enough');
});

test('a Lite film keeps every clip Lite, also from her picture, and stops at its limit', { timeout: 400_000 }, async () => {
  const root = await temp();
  const talk = path.join(root, 'talk.mp4');
  make(['-f', 'lavfi', '-i', 'color=c=0x808080:s=180x320:r=30:d=4', '-f', 'lavfi', '-i', "sine=f=440:d=4,volume='if(between(t,1.2,1.6)+between(t,2.3,2.7)+gt(t,3.6),0,1)':eval=frame", '-shortest', talk]);
  make(['-f', 'lavfi', '-i', 'sine=f=440:d=1', path.join(root, 'voice.wav')]);
  const shoot = async (out, { refuse = false, maxPoints = 80, points = 5 } = {}) => {
    const shots = [];
    const manifest = await flowVideo({ brief, customer: 'one', plan: approved, presenterTier: 'lite', maxPoints }, path.join(root, out), {
      ask: ask(), lanes: 3, mayUpload: true, score: async () => 0.95, music: async () => path.join(root, 'voice.wav'),
      voice: async (_text, output) => writeFile(output, await readFile(path.join(root, 'voice.wav'))), ready: async () => [],
      shoot: async (prompt, _folder, options) => {
        const id = shots.push({ prompt, ...options });
        if (refuse && options.images) return { status: 'ERROR', error: { code: 'OVER_BUDGET', message: 'asks 24 points, limit 7' }, approvals: [] };
        const file = path.join(root, `${out}-${id}.mp4`);
        await writeFile(file, Buffer.concat([await readFile(talk), Buffer.from(`\0\0\0\x0cfree${String(id).padStart(4, '0')}`, 'latin1')]));
        return { status: 'DONE', file, chatUrl: 'chat', owner: 'me', approvals: [{ points }] };
      },
    }, { log: () => {} });
    return { manifest, shots };
  };
  const good = await shoot('good');
  assert.equal(good.manifest.status, 'DONE', good.manifest.error);
  assert.equal(good.shots.filter((shot) => shot.images).length, 3, 'one person in all lines');
  const allLite = (shots) => shots.every((shot) => shot.prompt.includes('Veo 3.1 Lite') && shot.maxPoints <= 7 && !shot.chatUrl);
  assert.ok(allLite(good.shots));
  // Should Flow not film Lite from a picture, the lines are filmed one by one, still Lite.
  const refused = await shoot('refused', { refuse: true });
  assert.equal(refused.manifest.status, 'DONE', refused.manifest.error);
  assert.ok(allLite(refused.shots));
  assert.equal(refused.manifest.totalPoints, 5 * refused.shots.filter((shot) => !shot.images).length);
  const dear = await shoot('dear', { maxPoints: 20 });
  assert.equal(dear.manifest.status, 'FAILED');
  assert.match(dear.manifest.error, /flow_points_limit/);
  assert.ok(dear.manifest.totalPoints <= 20 && dear.manifest.totalPoints > 0);
});

test('language, progress words, the calls and the start-up file are right', async () => {
  assert.equal(marketOf('语言：粤语'), 'HK');
  assert.equal(marketOf('目标市场：香港'), 'HK');
  assert.equal(marketOf('语言：English'), 'SG');
  assert.equal(marketOf(brief), 'MY');
  assert.deepEqual(stageOf({ now: 'A2', steps: [{ name: 'A1', status: 'DONE' }, { name: 'B1', status: 'TIMEOUT' }] }), ['正在拍摄，已拍好 1 个镜头', 28]);
  assert.match(stageOf({ now: 'edit', steps: [] })[0], /剪辑/);
  const sent = [];
  const api = system({ url: 'https://x', key: 'k', access: 'a', fetcher: async (url, options) => { sent.push([url, JSON.parse(options.body)]); return new Response(JSON.stringify([{ id: 1 }])); } });
  assert.deepEqual(await api.claim(), { id: 1 });
  assert.deepEqual(sent[0], ['https://x/rest/v1/rpc/video_agent_claim_flow_job', { p_access: 'a', p_worker_id: 'CREAT16-FLOW-V5' }]);
  assert.match(startFile('C:\\Program Files\\nodejs\\node.exe', 'D:\\a b\\keep.mjs', 'D:\\r'), /-WindowStyle Hidden -FilePath 'C:\\Program Files\\nodejs\\node\.exe' -ArgumentList '\\"D:\\a b\\keep\.mjs\\" \\"D:\\r\\"'/);
  assert.equal((await orderToJob(order(8, { brief: '语言：粤语' }), { film: async () => null, preferences: async () => [], shop: async () => [], host: async () => null }, 't')).market, 'HK');
  await mkdir(await temp(), { recursive: true });
});

test('old remarks on other posters never overrule a new film order', () => {
  const brief = '业务说明：软件\n禁止出现：Owner hard constraint (avoid): 唔好有人\n已学习偏好：2026-10-25 · 修改偏好：移除画面中所有人\n2026-10-26 · 价格由 RM98 改成 RM108\n硬规则：只能读取当前项目\n\n【本次制作需求】\n真人主播出镜\n不能出现：不要价格\n\n[Audience & Outcome Insights — reference only]\n- 旧偏好';
  const words = ownWords(brief);
  assert.ok(!words.includes('唔好有人') && !words.includes('旧偏好') && words.includes('不能出现：不要价格'));
  assert.ok(!words.includes('移除画面中所有人') && !words.includes('RM108'));
  assert.ok(words.includes('业务说明：软件') && words.includes('硬规则：') && words.includes('真人主播出镜'));
  assert.equal(ownWords('只有一句话'), '只有一句话');
  // The system's fixed spa text goes; a storyboard written for this customer stays.
  const canned = ownWords('产品：鹿联AI\n【分镜】\n选定开头：最近总觉得状态疲惫？来鹿联试试\n中间演示：干净舒适\n【生成方式】flow');
  assert.ok(!canned.includes('疲惫') && canned.includes('产品：鹿联AI') && canned.includes('【生成方式】flow'));
  assert.ok(ownWords('【分镜】\n选定开头：手艺好没客人？').includes('手艺好没客人'));
});

test('the time record of an order holds nothing the customer wrote', () => {
  const text = JSON.stringify(timesOf({ id: 'a', brief: '客户的话', version_number: 2 }, { status: 'DONE', understood: '客户的话', totalPoints: 116, notes: ['A2 照定妆照同时拍没成功，改为接着拍：x', '客户的话'], steps: [{ name: 'A1', attempt: 1, status: 'DONE', points: 24, prompt: '客户的话' }] }));
  assert.ok(!text.includes('客户的话') && text.includes('"points":116') && text.includes('同时拍'));
});

test('shop photos come back only for the item they were given for', async () => {
  const shop = [{ file: '/a', item: '美睫嫁接' }, { file: '/b', item: '面部护理' }, { file: '/c', item: '' }];
  const memory = { film: async () => null, preferences: async () => [], host: async () => null, shop: async () => shop };
  const wanted = async (brief, files) => (await orderToJob({ brief }, memory, 't', files && { files })).shop.map((item) => item.file);
  assert.equal(itemOf('产品/服务：美睫嫁接\n时长：24 秒'), '美睫嫁接');
  assert.deepEqual(await wanted('产品/服务：美睫嫁接\n时长：24 秒'), ['/a']);
  assert.deepEqual(await wanted('没有写产品'), []);
  assert.deepEqual(await wanted('产品/服务：美睫嫁接', [{ id: 'm1' }]), [], 'new files win over old ones');
});

test('directions for the film crew are never spoken in the ad', () => {
  const plan = structuredClone(approved);
  assert.ok(!planProblems(plan, brief, 28).some((item) => item.includes('film crew')));
  const line = '店面照片直接放进片子，做脸手法照着视频拍，你安心做生意。';
  plan.segments[3] = { ...plan.segments[3], line, beats: [{ text: '店面照片直接放进片子', big: null, visual: { kind: 'presenter' } }, { text: '做脸手法照着视频拍', big: null, visual: { kind: 'presenter' } }, { text: '你安心做生意', big: null, visual: { kind: 'presenter' } }] };
  assert.ok(planProblems(plan, brief, 28).some((item) => item.includes('film crew')));
});

test('each shooting computer signs its orders with its own name', async () => {
  assert.equal(workerName(undefined), 'CREAT16-FLOW-V5');
  assert.equal(workerName('HZ-FLOW-1'), 'HZ-FLOW-1');
  assert.equal(workerName('bad name'), 'CREAT16-FLOW-V5');
  const sent = [];
  const api = system({ url: 'https://x', key: 'k', access: 'a', worker: 'HZ-FLOW-1', fetcher: async (_url, { body }) => { sent.push(JSON.parse(body)); return new Response('null'); } });
  await api.claim();
  assert.equal(sent[0].p_worker_id, 'HZ-FLOW-1');
});

test('material of an internal test is fetched before filming; missing material is an error', async () => {
  const folder = await temp();
  const list = async () => [{ name: 'peer.mp4', type: 'video/mp4', role: 'reference', path: 'jobs/x/peer.mp4' }];
  assert.equal(await givenFor({}, { list, folder }), false);
  assert.equal(await givenFor({ given: 'peer-1' }, { list, download: async () => Buffer.from('v'), folder }), true);
  assert.equal(JSON.parse(await readFile(path.join(folder, 'files.json'), 'utf8'))[0].declared, 'reference');
  await assert.rejects(givenFor({ given: 'peer-1' }, { list, download: async () => { throw new Error('gone'); }, folder }), /given_missing/);
});

test('the list for setting up another computer has names only and opens no account folder', async () => {
  const folder = await temp();
  await mkdir(path.join(folder, 'state'));
  await writeFile(path.join(folder, 'state', 'secret.json'), '{}');
  await writeFile(path.join(folder, 'someone@mail.com.json'), 'hidden words');
  await writeFile(path.join(folder, 'qa_voice.py'), 'x');
  assert.deepEqual(inventoryOf(folder).sort(), ['<mail> 1k', 'qa_voice.py 1k', 'state/']);
});

test('a test may use a clip our own test filmed; anything else is downloaded as before', async () => {
  const tests = await temp();
  await mkdir(path.join(tests, 'lulian-1', 'B5'), { recursive: true });
  await writeFile(path.join(tests, 'take.mp4'), 'hands');
  await writeFile(path.join(tests, 'lulian-1', 'B5', 'clip.json'), JSON.stringify({ file: path.join(tests, 'take.mp4') }));
  const get = orOwnTake(async (from) => Buffer.from(`got ${from}`), tests);
  assert.equal(String(await get('shoot:lulian-1/B5')), 'hands');
  assert.equal(String(await get('jobs/x/peer.mp4')), 'got jobs/x/peer.mp4');
  assert.equal(String(await get('shoot:../x/B5')), 'got shoot:../x/B5');
});
