// Internal test loop for the owner's own computer (#4840). The owner starts it
// once in a visible window; it runs only studio5 on a brief from this folder,
// each time test-request.json names a new run, and stops by itself.
//   node worker/flow/test-loop.mjs <output folder>
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = 'xiandaodashuaige-create/lulian-ai-beauty-ads';
export const LIMITS = { points: 6000, perRun: 200, runs: 40, hours: 14 }; // 1000 + 5000 more approved by the owner on 2026-12-24 13:13
const read = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };

export const spentIn = (root) => (existsSync(root) ? readdirSync(root) : [])
  .reduce((sum, name) => sum + (read(path.join(root, name, 'manifest.json'))?.totalPoints ?? 0), 0);

/** What to do next: a run, 'wait', or a reason to stop. */
export function decide(request, { finished, spent, runs, hours }) {
  if (request?.stop) return { stop: '测试已完成' };
  if (runs >= LIMITS.runs) return { stop: `已跑 ${runs} 次，到上限` };
  if (hours >= LIMITS.hours) return { stop: `已开 ${LIMITS.hours} 小时，自动结束` };
  if (spent + LIMITS.perRun > LIMITS.points) return { stop: `已用 ${spent} 点，再拍会超过 ${LIMITS.points} 点` };
  const safe = (value) => /^[a-z0-9-]{1,40}$/.test(String(value ?? ''));
  if (!safe(request?.run) || !safe(request?.brief) || finished(request.run)) return { wait: true };
  return { run: request.run, brief: request.brief };
}

/** One line Claude can read from afar: no accounts, no paths. */
export function statusLine(state, { run, spent, manifest, note, now = new Date() }) {
  const steps = manifest?.steps ?? [];
  const last = String(manifest?.now ?? steps.at(-1)?.step ?? steps.at(-1)?.name ?? '').replace(/[^\w-]/g, '').slice(0, 40);
  // Free text may quote a page or a path; accounts and folders stay on the computer.
  const clean = (text) => String(text ?? '').replace(/\S+@\S+/g, '<mail>').replace(/[A-Za-z]:[\\/][^\s'"]*/g, '<path>').replace(/[\s|]+/g, ' ').slice(0, 500);
  const timing = Object.entries(manifest?.timing ?? {}).map(([name, seconds]) => `${name}:${seconds}s`).join(',');
  return [now.toISOString(), state, run ? `run=${run}` : '', `points=${spent}/${LIMITS.points}`,
    manifest?.status ? `status=${manifest.status}` : '', steps.length ? `steps=${steps.length}` : '', last ? `last=${last}` : '',
    timing ? `time=${timing}` : '', manifest?.error ? `error=${clean(manifest.error)}` : '', note ? `note=${clean(note)}` : ''].filter(Boolean).join(' | ');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = path.resolve(process.argv[2] ?? 'studio5-output');
  // The order worker runs one test at a time and handles sign-in and updates itself.
  const once = process.argv.includes('--once');
  const repo = path.join(HERE, '..', '..');
  // A newer copy of this file takes over from the running one, limits included.
  const self = fileURLToPath(import.meta.url);
  const source = readFileSync(self, 'utf8');
  const carried = (() => { try { return JSON.parse(process.env.STUDIO5_LOOP_STATE); } catch { return {}; } })();
  const started = carried.started ?? Date.now();
  const tried = new Set(carried.tried ?? []);
  const sleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));
  const say = (text) => console.log(`${new Date().toLocaleTimeString()} ${text}`);
  const otherRun = () => process.platform === 'win32' && Number(spawnSync('powershell', ['-NoProfile', '-Command',
    "@(Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*studio5.mjs*' -or $_.CommandLine -like '*sign-in.mjs*' }).Count"], { encoding: 'utf8', windowsHide: true }).stdout) > 0;
  // Two windows would pull the same Chrome out of each other's hands and lose
  // the sign-in, so the window opened last works and an older one ends.
  const owner = path.join(root, 'loop-owner.json');
  const me = carried.me ?? `${process.pid}-${Date.now()}`;
  mkdirSync(root, { recursive: true });
  if (!carried.me) writeFileSync(owner, JSON.stringify({ me }));
  const replaced = () => (read(owner)?.me ?? me) !== me;
  // Best effort: a failed report must never stop the shoot.
  let known = false;
  const report = (state, run, note) => {
    const spent = spentIn(root);
    const notes = statusLine(state, { run, spent, note, manifest: run ? read(path.join(root, run, 'manifest.json')) ?? read(path.join(root, run, 'progress.json')) : null });
    const gh = (...args) => spawnSync('gh', ['release', ...args, '-R', REPO], { windowsHide: true, timeout: 60_000 }).status === 0;
    known ||= gh('view', 'studio5-status') || gh('create', 'studio5-status', '--draft', '--title', 'studio5 internal test status', '--notes', notes);
    if (known) gh('edit', 'studio5-status', '--notes', notes);
  };
  const shoot = (args, run) => new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: repo, stdio: 'inherit', windowsHide: true });
    const timer = setInterval(() => report('shooting', run), 3 * 60_000);
    const end = (code) => { clearInterval(timer); resolve(code); };
    child.on('error', () => end(1));
    child.on('close', end);
  });
  // The file host is not always reachable from here; the API is, so files that
  // will not upload travel as loose objects of the private repository.
  const deliver = (run, files) => {
    const tag = `studio5-${run}`;
    const gh = (args, minutes = 1) => spawnSync('gh', args, { windowsHide: true, timeout: minutes * 60_000, encoding: 'utf8', maxBuffer: 1 << 26 });
    if (gh(['release', 'view', tag, '-R', REPO]).status !== 0) gh(['release', 'create', tag, '--draft', '--title', `studio5 internal test ${run}`, '--notes', 'Internal test, do not publish', '-R', REPO]);
    const sent = [];
    const lost = [];
    for (const file of files) {
      const name = path.basename(file);
      if (gh(['release', 'upload', tag, file, '--clobber', '-R', REPO], 3).status === 0) { sent.push(name); continue; }
      const body = path.join(os.tmpdir(), `studio5-${name}.json`);
      writeFileSync(body, JSON.stringify({ content: readFileSync(file).toString('base64'), encoding: 'base64' }));
      const blob = gh(['api', `repos/${REPO}/git/blobs`, '--input', body, '--jq', '.sha'], 10);
      const sha = String(blob.stdout ?? '').trim();
      if (blob.status === 0 && /^[0-9a-f]{40}$/.test(sha)) sent.push(`${name}=${sha}`); else lost.push(`${name}: ${String(blob.stderr || blob.error?.message || 'timeout').slice(-120)}`);
    }
    return [`files=${sent.join(',')}`, ...(lost.length ? [`lost=${lost.join('; ')}`] : [])].join(' ');
  };
  report('started');
  let waiting = '';
  let logins = 0;
  const signIn = async () => {
    const profile = String(process.env.FLOW_PROFILES || '').split(';')[0];
    if (!profile || logins >= 3) return false;
    for (let i = 0; i < 40 && otherRun(); i += 1) { if (!i) say('旧窗口还在用这个 Chrome，等它结束再打开登录页'); await sleep(15); }
    if (replaced()) return false;
    logins += 1;
    say('需要登录 Flow。Chrome 现在会开在屏幕左上方：');
    say('  1 看到「使用 Google Flow 创建」就点它  2 登录有点数的账号  3 看到自己的项目页后，关掉那个 Chrome');
    say('  关掉后会自动接着拍，这个黑色窗口不用按任何键');
    report('waiting-for-sign-in');
    return spawnSync(process.execPath, [path.join(HERE, 'sign-in.mjs'), profile], { stdio: 'inherit' }).status === 0;
  };
  // The last run ended at the sign-in page: ask first, do not film into it again.
  const latest = (existsSync(root) ? readdirSync(root) : []).map((name) => path.join(root, name, 'manifest.json')).filter((file) => existsSync(file))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  if (!once && latest && !carried.started && read(latest)?.error?.includes('flow_account_not_logged_in')) await signIn();
  let lastReport = Date.now();
  for (;;) {
    if (replaced()) { say('你打开了新的窗口，这个旧窗口到此结束，可以关掉'); break; }
    spawnSync('git', ['pull', '--ff-only', '--quiet'], { cwd: repo, windowsHide: true, timeout: 120_000 });
    if (!once && readFileSync(self, 'utf8') !== source) {
      say('程序有更新，自动换成新版');
      const state = JSON.stringify({ started, me, tried: [...tried] });
      process.exitCode = spawnSync(process.execPath, [self, ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, STUDIO5_LOOP_STATE: state } }).status ?? 1;
      break;
    }
    const next = decide(read(path.join(HERE, 'test-request.json')), {
      finished: (name) => tried.has(name) || read(path.join(root, name, 'manifest.json'))?.status === 'DONE',
      spent: spentIn(root), runs: tried.size, hours: (Date.now() - started) / 3_600_000,
    });
    if (once && (next.wait || tried.size)) { report('waiting'); break; }
    if (next.stop) { say(`结束：${next.stop}`); report('stopped'); break; }
    const reason = next.wait ? '等 Claude 看片和修改，不用操作' : otherRun() ? '另一个窗口正在拍，等它结束' : '';
    if (reason) { if (reason !== waiting) say(reason); if (reason !== waiting || Date.now() - lastReport > 10 * 60_000) { report(next.wait ? 'waiting' : 'other-window-shooting'); lastReport = Date.now(); } waiting = reason; await sleep(60); continue; }
    waiting = '';
    tried.add(next.run);
    say(`开始试拍 ${next.run}，已用 ${spentIn(root)} 点，上限 ${LIMITS.points}`);
    report('shooting', next.run);
    const output = path.join(root, next.run);
    // Proof of an earlier try of this run must not pass for today's.
    for (const step of existsSync(output) ? readdirSync(output, { withFileTypes: true }) : []) {
      if (!step.isDirectory()) continue;
      for (const name of readdirSync(path.join(output, step.name))) if (name.startsWith('why')) rmSync(path.join(output, step.name, name), { force: true });
    }
    const code = await shoot([path.join(HERE, 'studio5.mjs'), path.join(HERE, 'examples', `${next.brief}.json`), output], next.run);
    report(code === 0 ? 'finished' : code === 3 ? 'needs-sign-in' : 'failed', next.run);
    const files = ['manifest.json', 'plan.json', 'materials.json', ...(code === 0 ? ['final.mp4', 'cover.jpg'] : [])].map((name) => path.join(output, name)).filter((file) => existsSync(file));
    // What the page looked like when a clip went wrong, newest clip last.
    const troubled = existsSync(output) ? readdirSync(output).filter((step) => ['why.txt', 'why-download.txt'].some((name) => existsSync(path.join(output, step, name)))).slice(0, 5) : [];
    for (const step of troubled) {
      for (const name of ['why.txt', 'why-accounts.txt', 'why-download.txt', 'why-download.png', 'why.png', 'why-media.png']) {
        const from = path.join(output, step, name);
        if (!existsSync(from)) continue;
        const to = path.join(output, `${step}-${name}`);
        copyFileSync(from, to);
        files.push(to);
      }
    }
    say('正在把结果传给 Claude');
    report(code === 0 ? 'finished' : code === 3 ? 'needs-sign-in' : 'failed', next.run, deliver(next.run, files));
    say(code === 0 ? `${next.run} 拍完，已传给 Claude` : `${next.run} 没拍完，已把原因传给 Claude`);
    // Signing in needs the owner; the window that started this loop handles it.
    if (code === 3 && !once) {
      if (replaced()) continue;
      if (!await signIn()) { process.exitCode = 3; break; }
      tried.delete(next.run);
    }
  }
}
