// Takes flow_video orders from the system, films them with studio5 and hands
// the film back. Started hidden at sign-in by keep.mjs; needs no window.
//   node worker/flow/flow-worker.mjs
// FLOW_RUNNER_DIR points at the local flow-runner folder, VIDEO_AGENT_ACCESS is
// the worker's own key in this computer's environment.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { copyFile } from 'node:fs/promises';
import { customerKey, memoryOf } from './customer.mjs';
import { fetchMaterials, keepOwn } from './materials.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (file, fallback = null) => { try { return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return fallback; } };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Language of the film, from the order's own words. */
export function marketOf(brief) {
  const text = String(brief ?? '');
  const named = text.match(/(?:语言|語言)\s*[：:]\s*([^\n]+)/)?.[1] ?? '';
  if (/粤语|粵語|广东话|廣東話|Cantonese/i.test(named)) return 'HK';
  if (/英文|英语|英語|English/i.test(named) && !/普通话|中文|华语|國語|国语/.test(named)) return 'SG';
  if (/普通话|中文|华语|國語|国语|Mandarin/i.test(named)) return 'MY';
  return /粤语|粵語|目标市场\s*[：:]\s*香港|目標市場\s*[：:]\s*香港/.test(text) ? 'HK' : 'MY';
}

/** What the customer sees while the film is made. */
export function stageOf(progress) {
  const done = new Set((progress?.steps ?? []).filter((step) => step.reused || step.status === 'DONE').map((step) => step.name));
  const made = [...done].filter((name) => /^[ABC]\d$/.test(name)).length;
  const now = String(progress?.now ?? '');
  if (now === 'edit') return ['正在剪辑和配字幕', 92];
  if (now === 'look') return ['正在看你给的素材', 10];
  if (!progress || now === 'plan') return ['正在写脚本和分镜', 12];
  if (now === 'ready' && !made) return ['准备好了，开始拍摄', 18];
  return [`正在拍摄，已拍好 ${made} 个镜头`, Math.min(88, 20 + made * 8)];
}

/** The order's own words. Some things in an order are not the customer's:
 * "已学习偏好", the remembered bans and the insights hold old remarks on posters
 * of other shops ("no people in the picture"; this order's own bans stand under
 * "不能出现"), and a storyboard the system could not write with AI is a fixed text
 * about a spa. They would overrule what this customer asked for. */
export const ownWords = (brief) => String(brief ?? '')
  .replace(/已学习偏好：[\s\S]*?(?=\n硬规则：|\n*【本次制作需求】|$)/, '')
  .replace(/^禁止出现：.*Owner hard constraint.*\n?/m, '')
  .replace(/\n*\[Audience & Outcome Insights[\s\S]*$/, '')
  .replace(/【分镜】[\s\S]*?(?=\n【|\n确认后|$)/, (board) => (/护理师细致操作过程，自然带出核心亮点|最近总觉得状态疲惫？来/.test(board) ? '' : board));

/** What this film sells. A shop's photos are used again only for the same item:
 * showing the wrong machine is worse than showing none. */
export const itemOf = (brief) => (String(brief ?? '').match(/(?:产品\/服务|Product \/ service)[：:]\s*(.+)/)?.[1] ?? '').trim();

/** Every film is Lite. Only an order the system marked as the premium version
 * uses the original model for the presenter (D-220 item 5). */
export const premiumOf = (brief) => /^【生成方式】.*\btier\s*=\s*premium\b/im.test(String(brief ?? ''));

/** Explicit brand/shop name carried on the order or stated in the brief. */
export const brandOf = (order) => {
  for (const field of [order?.brand, order?.brand_name, order?.shop_name, order?.store_name]) {
    if (typeof field === 'string' && field.trim()) return field.trim();
  }
  const matched = String(order?.brief ?? '').match(/(?:^|\n)\s*(?:品牌名?|店名|Brand)\s*[：:]\s*([^\n，。,；;]+)/i)?.[1]?.trim() ?? '';
  return matched;
};

/** An order as the filming engine wants it. A change reuses the customer's own earlier film. */
export async function orderToJob(order, memory, customer, { files = [], missed = [] } = {}) {
  const parent = order.revision_prompt ? await memory.film(order.parent_job_id) : null;
  const premium = premiumOf(order.brief);
  const brand = brandOf(order);
  return {
    market: marketOf(order.brief), customer, presenterTier: premium ? 'original' : 'lite', maxPoints: premium ? 200 : 80,
    ...(brand ? { brand } : {}),
    brief: parent || !order.revision_prompt ? ownWords(order.brief) : `${ownWords(order.brief)}\n\n客户对上一版的修改要求，必须做到：${order.revision_prompt}`,
    preferences: await memory.preferences(),
    files, missed, shop: files.length ? [] : (await memory.shop()).filter((item) => item.item && item.item === itemOf(order.brief)).slice(-4), host: await memory.host(),
    ...(parent ? { previous: parent.folder, revision: order.revision_prompt } : {}),
  };
}

/** Every shooting computer has its own name: orders remember who films them. */
export const workerName = (value) => (/^[A-Z0-9][A-Z0-9-]{2,39}$/.test(value ?? '') ? value : 'CREAT16-FLOW-V5');

/** Material for an internal test: storage paths come from a branch of the
 * private repository, because this repository is public. */
/** Test material may be a clip our own test filmed earlier, named shoot:<run>/<shot>. Orders never come this way. */
export const orOwnTake = (download, tests) => async (from) => {
  const [, run, shot] = String(from).match(/^shoot:([a-z0-9-]{1,40})\/([A-Z]\d)$/) ?? [];
  return run ? readFileSync(JSON.parse(readFileSync(path.join(tests, run, shot, 'clip.json'), 'utf8')).file) : download(from);
};

export async function givenFor(brief, { list, download, folder }) {
  if (!/^[a-z0-9-]{1,40}$/.test(brief?.given ?? '')) return false;
  const { files, missed } = await fetchMaterials({ input_files: await list(brief.given) }, download, folder);
  writeFileSync(path.join(folder, 'files.json'), JSON.stringify(files));
  if (!files.length || missed.length) throw new Error(`given_missing ${missed.length}`);
  return true;
}

export function system({ url, key, access, worker = 'CREAT16-FLOW-V5', fetcher = fetch }) {
  const headers = { apikey: key, Authorization: `Bearer ${key}` };
  const call = async (name, body) => {
    const answer = await fetcher(`${url}/rest/v1/rpc/${name}`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_access: access, ...body }), signal: AbortSignal.timeout(60_000) });
    const text = await answer.text();
    if (!answer.ok) throw new Error(`${name} ${answer.status} ${text.slice(0, 200)}`);
    const value = text ? JSON.parse(text) : null;
    return Array.isArray(value) ? value[0] ?? null : value;
  };
  const place = (file) => file.split('/').map(encodeURIComponent).join('/');
  return {
    claim: () => call('video_agent_claim_flow_job', { p_worker_id: worker }),
    beat: (id, stage, progress) => call('video_agent_worker_heartbeat', { p_job_id: id, p_worker_id: worker, p_stage: stage, p_progress: progress }).catch(() => {}),
    update: (id, { status = null, progress = null, stage = null, files = null, error = null }) => call('video_agent_worker_update', { p_job_id: id, p_status: status, p_progress: progress, p_stage: stage, p_output_files: files, p_error_message: error }),
    seal: (id, sha256) => call('video_agent_worker_set_artifact_metadata', { p_job_id: id, p_worker_id: worker, p_output_sha256: sha256 }),
    async download(from) {
      // Internal tests may use a freely licensed picture; nothing of ours is sent along.
      if (from.startsWith('https://commons.wikimedia.org/wiki/Special:FilePath/')) {
        const free = await fetcher(from, { headers: { 'User-Agent': 'lulian-internal-test/1.0' }, signal: AbortSignal.timeout(60_000) });
        if (!free.ok) throw new Error(`download ${free.status}`);
        return Buffer.from(await free.arrayBuffer());
      }
      const answer = await fetcher(`${url}/storage/v1/object/video-agent-inputs/${place(from)}`, { headers, signal: AbortSignal.timeout(180_000) });
      if (!answer.ok) throw new Error(`download ${answer.status}`);
      return Buffer.from(await answer.arrayBuffer());
    },
    async upload(id, file) {
      const given = await call('video_agent_issue_path', { p_job_id: id, p_bucket: 'video-agent-results', p_file_name: 'flow-video.mp4' });
      const to = typeof given === 'string' ? given : Object.values(given ?? {})[0];
      const answer = await fetcher(`${url}/storage/v1/object/video-agent-results/${place(to)}`, { method: 'POST', headers: { ...headers, 'Content-Type': 'video/mp4' }, body: readFileSync(file), signal: AbortSignal.timeout(300_000) });
      if (!answer.ok) throw new Error(`upload ${answer.status}`);
      return to;
    },
  };
}

/** What the shooting folder holds, for setting up another computer: names and
 * sizes only. Folders with accounts, films or logs are named but not opened. */
export function inventoryOf(runner) {
  const closed = /^(state|jobs|done|failed|results?|output|logs?|profiles?|node_modules|asr-venv|\.git)$/i;
  const list = (folder, depth) => readdirSync(folder, { withFileTypes: true }).flatMap((one) => {
    const name = path.relative(runner, path.join(folder, one.name)).replaceAll('\\', '/').replace(/\S+@\S+/g, '<mail>');
    if (!one.isDirectory()) return [`${name} ${Math.ceil(statSync(path.join(folder, one.name)).size / 1024)}k`];
    return closed.test(one.name) || depth >= 3 ? [`${name}/`] : list(path.join(folder, one.name), depth + 1);
  });
  return list(runner, 0).slice(0, 400);
}

/** The film is finished and paid for: a short fault of the system is waited out. */
async function patiently(work, { wait, log }) {
  const pauses = [5, 20, 60, 120];
  for (let tries = 0; ; tries += 1) {
    try { return await work(); } catch (error) {
      if (tries >= pauses.length || /not_claimed_by_worker|invalid_sha256|unauthorized/.test(error.message)) throw error;
      log(`seal ${error.message}`);
      await wait(pauses[tries] * 1000);
    }
  }
}

/** Films one order and delivers it. Returns true when Flow needs a sign-in first. */
export async function serve(order, { api, results, memories, film, log = () => {}, wait = sleep }) {
  const folder = path.join(results, String(order.id));
  if (!/^[0-9a-f-]{36}$/i.test(String(order.id))) throw new Error('order_id_invalid');
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, 'order.json'), JSON.stringify(order));
  const customer = customerKey(order.external_tenant_id, order.external_project_id);
  const memory = memoryOf(memories, customer);
  const manifestFile = path.join(folder, 'manifest.json');
  let manifest = read(manifestFile);
  if (manifest?.status !== 'DONE') {
    await api.beat(order.id, order.input_files?.length ? '正在看你给的素材' : '正在准备', 9);
    const job = await orderToJob(order, memory, customer, api.download ? await fetchMaterials(order, api.download, path.join(folder, 'given')) : {});
    if (job.market !== 'MY') throw new Error('这个市场的语言（粤语或英语）新程序还没开放');
    const jobFile = path.join(folder, 'job.json');
    writeFileSync(jobFile, JSON.stringify(job));
    await api.beat(order.id, '正在写脚本和分镜', 10);
    let last = '';
    const timer = setInterval(() => {
      const [stage, progress] = stageOf(read(path.join(folder, 'progress.json')));
      if (stage !== last || Date.now() % 120_000 < 10_000) { last = stage; void api.beat(order.id, stage, progress); }
    }, 10_000);
    try { await film(jobFile, folder); } finally { clearInterval(timer); }
    manifest = read(manifestFile);
    if (manifest?.error?.includes('flow_account_not_logged_in')) return true;
    if (manifest?.status !== 'DONE') throw Object.assign(new Error(`出片失败：${manifest?.stage ?? manifest?.error ?? '程序中途停了'}`), manifest?.stage ? { stage: manifest.stage } : {});
  }
  await api.beat(order.id, '拍好了，正在回传', 95);
  const to = await api.upload(order.id, manifest.deliverable);
  // The customer can only confirm a film whose checksum is on the order, and it
  // can only be written while the order is still being worked on.
  await patiently(() => api.seal(order.id, createHash('sha256').update(readFileSync(manifest.deliverable)).digest('hex')), { wait, log });
  await api.update(order.id, { status: 'completed', progress: 100, stage: ['已完成，可查看成片', manifest.understood, manifest.qaNote, ...(manifest.unread ?? [])].filter(Boolean).map((part) => String(part).replace(/[。.\s]+$/, '')).join('。') + '。',
    files: [{ name: 'flow-video.mp4', path: to, type: 'video/mp4', usage: manifest.usage, tier: read(path.join(folder, 'job.json'))?.presenterTier === 'lite' ? 'lite' : 'premium' }] });
  writeFileSync(path.join(folder, 'DELIVERED'), new Date().toISOString());
  const used = read(path.join(folder, 'materials.json'), []).filter((item) => !item.mark);
  if (used.length) try { await memory.shop((await keepOwn(used, path.join(memories, `${customer}-shop`), copyFile)).map((item) => ({ ...item, item: itemOf(order.brief) }))); } catch (error) { log(`shop ${error.message}`); }
  await memory.remember({ job: order.id, folder, plan: read(path.join(folder, 'plan.json')), points: manifest.totalPoints, lasting: manifest.lasting, request: order.revision_prompt });
  log(`delivered ${order.id} points=${manifest.totalPoints}`);
  return false;
}

/** Where the minutes of an order went: names of steps, times and points, and
 * nothing the customer wrote. */
export function timesOf(order, manifest) {
  return { order: order.id, version: order.version_number ?? 1, ordered: order.created_at ?? null, startedAt: manifest?.startedAt, finishedAt: manifest?.finishedAt, status: manifest?.status ?? null, seconds: manifest?.seconds, points: manifest?.totalPoints, voiceScores: manifest?.voiceScores, timing: manifest?.timing,
    steps: (manifest?.steps ?? []).map(({ name, attempt, status, points, why, from, to }) => ({ name, attempt, status, points, from, to, why: why ? String(why).replace(/\S+@\S+/g, '<mail>').slice(0, 160) : undefined })),
    sideBySide: (manifest?.notes ?? []).filter((note) => note.includes('同时拍')).map((note) => String(note).slice(0, 200)) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const repo = path.join(HERE, '..', '..');
  const runner = process.env.FLOW_RUNNER_DIR;
  const results = path.join(repo, '..', 'studio5-orders');
  const tests = path.join(repo, '..', 'studio5-output');
  mkdirSync(results, { recursive: true });
  const log = (text) => { const line = `${new Date().toISOString()} ${String(text).replace(/\S+@\S+/g, '<mail>')}`; console.log(line); };
  const config = read(path.join(runner, 'config.json'), {});
  // The public key of the video system is in the earlier worker on this computer.
  // A newer computer has no earlier worker; the same public key is in this repository.
  const publicKey = (file, form) => { try { return readFileSync(file, 'utf8').match(form)?.[1]; } catch { return null; } };
  const key = process.env.VIDEO_AGENT_KEY || config.supabaseKey || publicKey(path.join(runner, 'flow-worker.mjs'), /const KEY = '([^']+)'/)
    || publicKey(path.join(repo, 'supabase', 'functions', 'video-agent-v0', 'index.ts'), /PUBLIC_KEY = "([^"]+)"/);
  if (!key || !(process.env.VIDEO_AGENT_ACCESS?.length >= 32)) { log('没有找到领单用的钥匙，停下'); process.exit(4); }
  const name = workerName(process.env.FLOW_WORKER_NAME);
  const main = name === 'CREAT16-FLOW-V5';
  const api = system({ url: process.env.VIDEO_AGENT_URL || 'https://ejspsxjeelhsevldmnhl.supabase.co', key, access: process.env.VIDEO_AGENT_ACCESS, worker: name });
  const node = (args) => new Promise((resolve) => { const child = spawn(process.execPath, args, { cwd: repo, stdio: 'inherit', windowsHide: true }); child.on('error', () => resolve(1)); child.on('close', (code) => resolve(code ?? 1)); });
  const film = (job, folder) => node([path.join(HERE, 'studio5.mjs'), job, folder]);
  const tell = (kind, detail) => { log(`${kind} ${detail}`); if (config.alertIssue) spawnSync('gh', ['issue', 'comment', String(config.alertIssue), '-R', 'xiandaodashuaige-create/lulian-ai-beauty-ads', '-b', `Flow 出片员工告警｜${kind}｜${String(detail).replace(/\S+@\S+/g, '<mail>').slice(0, 600)}`], { windowsHide: true, timeout: 60_000 }); };
  const signIn = async (id) => {
    tell('FLOW_SIGN_IN_NEEDED', `${main ? '创16' : name} 上已打开 Flow 登录窗口，登录后关掉它，订单会自动继续`);
    const beat = setInterval(() => void api.beat(id, '拍摄账号需要重新登录，已通知处理', 15), 60_000);
    try { return await node([path.join(HERE, 'sign-in.mjs'), String(process.env.FLOW_PROFILES || '').split(';')[0]]) === 0; } finally { clearInterval(beat); }
  };
  const take = async (order) => {
    log(`order ${order.id} v${order.version_number ?? 1}`);
    const settings = { api, results, memories: path.join(runner, 'state', 'customers5'), film, log };
    try {
      if (await serve(order, settings) && (!await signIn(order.id) || await serve(order, settings))) throw new Error('拍摄账号没有登录成功');
    } catch (error) {
      tell('JOB_FAILED', `${order.id} ${error.message}`);
      await api.update(order.id, { status: 'failed', stage: '出片失败，已通知处理', error: String(error.message).slice(0, 900) }).catch(() => {});
      writeFileSync(path.join(results, String(order.id), 'FAILED'), String(error.message));
    }
  };
  const report = (order) => {
    const folder = path.join(results, String(order.id));
    const file = path.join(folder, `times-${String(order.id).slice(0, 8)}-v${order.version_number ?? 1}.json`);
    writeFileSync(file, JSON.stringify(timesOf(order, read(path.join(folder, 'manifest.json'))), null, 1));
    const gh = (...args) => spawnSync('gh', ['release', ...args, '-R', 'xiandaodashuaige-create/lulian-ai-beauty-ads'], { windowsHide: true, timeout: 60_000 }).status === 0;
    if (!gh('view', 'studio5-orders')) gh('create', 'studio5-orders', '--draft', '--title', 'studio5 order times', '--notes', 'Times and points only');
    gh('upload', 'studio5-orders', file, '--clobber');
  };
  // Asked for once, by name, in test-request.json.
  const lookedAt = (run) => {
    const from = path.join(tests, run, 'materials.json');
    const to = path.join(tests, `looked-at-${run}.json`);
    if (existsSync(to) || !existsSync(from)) return;
    writeFileSync(to, JSON.stringify(read(from, []).map(({ id, kind, seen, shows, looks, method, show, seconds }) => ({ id, kind, seen, shows, looks, method, show, seconds })), null, 1));
    spawnSync('gh', ['release', 'upload', 'studio5-orders', to, '--clobber', '-R', 'xiandaodashuaige-create/lulian-ai-beauty-ads'], { windowsHide: true, timeout: 60_000 });
  };
  // The parts another shooting computer needs: programs, fonts and music, named
  // one by one. No accounts, keys, voices, orders or films.
  const kit = (tag) => {
    const file = path.join(tests, `flow-kit-${tag}.zip`);
    if (existsSync(file)) return;
    const parts = ['flow-runner.mjs', 'package.json', 'package-lock.json', 'qa_voice.py', 'asr.py', 'assets'].filter((one) => existsSync(path.join(runner, one)));
    if (spawnSync('tar', ['-a', '-c', '-f', file, '-C', runner, ...parts], { windowsHide: true, timeout: 120_000 }).status !== 0) throw new Error('kit_failed');
    spawnSync('gh', ['release', 'upload', 'studio5-orders', file, '--clobber', '-R', 'xiandaodashuaige-create/lulian-ai-beauty-ads'], { windowsHide: true, timeout: 180_000 });
  };
  const inventory = (tag) => {
    const file = path.join(tests, `inventory-${tag}.json`);
    if (existsSync(file)) return;
    mkdirSync(tests, { recursive: true });
    const out = (command, args) => String(spawnSync(command, args, { encoding: 'utf8', windowsHide: true, timeout: 60_000 }).stdout ?? '').trim();
    const python = path.join(runner, 'asr-venv', 'Scripts', 'python.exe');
    writeFileSync(file, JSON.stringify({ computer: name, node: process.version, python: out(python, ['--version']), packages: out(python, ['-m', 'pip', 'freeze']).split(/\r?\n/), files: inventoryOf(runner) }, null, 1));
    spawnSync('gh', ['release', 'upload', 'studio5-orders', file, '--clobber', '-R', 'xiandaodashuaige-create/lulian-ai-beauty-ads'], { windowsHide: true, timeout: 60_000 });
  };
  const version = () => String(spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8', windowsHide: true }).stdout).trim();
  const mine = version();
  log(`start ${mine.slice(0, 8)}`);
  // The cut-out model is fetched once, beside everything else; it leaves no program running.
  spawn(path.join(runner, 'asr-venv', 'Scripts', 'python.exe'), ['-c', "from rembg import new_session; new_session('u2net_human_seg')"], { stdio: 'ignore', windowsHide: true }).on('error', () => {});
  // Orders this computer was still working on when it was switched off.
  for (const name of readdirSync(results)) {
    const folder = path.join(results, name);
    const order = read(path.join(folder, 'order.json'));
    if (order && !['DELIVERED', 'FAILED'].some((mark) => existsSync(path.join(folder, mark)))) await take(order);
  }
  for (let round = 0, fresh = true; ; round += 1) {
    // After every film too, so the next order never runs on an old version.
    if (fresh || round % 6 === 0) {
      fresh = false;
      spawnSync('git', ['pull', '--ff-only', '--quiet'], { cwd: repo, windowsHide: true, timeout: 120_000 });
      if (version() !== mine) { log('new version'); process.exit(0); } // keep.mjs starts it
    }
    let order = null;
    try { order = await api.claim(); } catch (error) { log(`claim ${String(error.message).slice(0, 160)}`); }
    if (order?.id) { await take(order); try { report(order); } catch (error) { log(`report ${error.message}`); } fresh = true; continue; }
    // Nothing ordered: an internal test asked for by Claude, inside its own limits.
    const wanted = read(path.join(HERE, 'test-request.json'));
    if (main && /^[a-z0-9-]{1,40}$/.test(wanted?.inventory ?? '')) try { inventory(wanted.inventory); } catch (error) { log(`inventory ${error.message}`); }
    if (main && /^[a-z0-9-]{1,40}$/.test(wanted?.kit ?? '')) try { kit(wanted.kit); } catch (error) { log(error.message); }
    if (main && /^lulian-\d{1,3}$/.test(wanted?.lookedAt ?? '')) lookedAt(wanted.lookedAt);
    const tried = path.join(tests, 'tried.json');
    // A test is for one named computer, or for the main one; never filmed twice.
    if (/^[a-z0-9-]{1,40}$/.test(wanted?.run ?? '') && (wanted.on ? wanted.on === name : main) && !(read(tried, []).includes(wanted.run))) {
      mkdirSync(tests, { recursive: true });
      writeFileSync(tried, JSON.stringify([...read(tried, []), wanted.run]));
      try {
        await givenFor(read(path.join(HERE, 'examples', `${wanted.brief}.json`)), { download: orOwnTake(api.download, tests), folder: path.join(tests, `${wanted.run}-given`),
          list: async (tag) => JSON.parse(spawnSync('gh', ['api', '-H', 'Accept: application/vnd.github.raw', `repos/xiandaodashuaige-create/lulian-ai-beauty-ads/contents/given/${tag}.json?ref=claude/studio5-given`], { encoding: 'utf8', windowsHide: true, timeout: 60_000 }).stdout) });
      } catch (error) { tell('TEST_MATERIAL', error.message); }
      await node([path.join(HERE, 'test-loop.mjs'), tests, '--once']);
      fresh = true;
      continue;
    }
    await sleep(20_000);
  }
}
