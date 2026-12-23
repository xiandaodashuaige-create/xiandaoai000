// Internal test loop for the owner's own computer (#4840). The owner starts it
// once in a visible window; it runs only studio5 on a brief from this folder,
// each time test-request.json names a new run, and stops by itself.
//   node worker/flow/test-loop.mjs <output folder>
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = 'xiandaodashuaige-create/lulian-ai-beauty-ads';
export const LIMITS = { points: 1000, perRun: 200, runs: 6, hours: 10 };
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = path.resolve(process.argv[2] ?? 'studio5-output');
  const repo = path.join(HERE, '..', '..');
  const started = Date.now();
  const tried = new Set();
  const sleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));
  const say = (text) => console.log(`${new Date().toLocaleTimeString()} ${text}`);
  const show = (program, args) => spawnSync(program, args, { cwd: repo, stdio: 'inherit', windowsHide: true }).status;
  const otherRun = () => process.platform === 'win32' && Number(spawnSync('powershell', ['-NoProfile', '-Command',
    "@(Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*studio5.mjs*' }).Count"], { encoding: 'utf8', windowsHide: true }).stdout) > 0;
  let waiting = '';
  for (;;) {
    spawnSync('git', ['pull', '--ff-only', '--quiet'], { cwd: repo, windowsHide: true });
    const next = decide(read(path.join(HERE, 'test-request.json')), {
      finished: (name) => tried.has(name) || read(path.join(root, name, 'manifest.json'))?.status === 'DONE',
      spent: spentIn(root), runs: tried.size, hours: (Date.now() - started) / 3_600_000,
    });
    if (next.stop) { say(`结束：${next.stop}`); break; }
    const reason = next.wait ? '等 Claude 看片和修改，不用操作' : otherRun() ? '另一个窗口正在拍，等它结束' : '';
    if (reason) { if (reason !== waiting) say(reason); waiting = reason; await sleep(60); continue; }
    waiting = '';
    tried.add(next.run);
    say(`开始试拍 ${next.run}，已用 ${spentIn(root)} 点，上限 ${LIMITS.points}`);
    const output = path.join(root, next.run);
    const code = show(process.execPath, [path.join(HERE, 'studio5.mjs'), path.join(HERE, 'examples', `${next.brief}.json`), output]);
    const tag = `studio5-${next.run}`;
    const files = ['manifest.json', 'plan.json', ...(code === 0 ? ['final.mp4', 'cover.jpg'] : [])].map((name) => path.join(output, name)).filter(existsSync);
    if (spawnSync('gh', ['release', 'view', tag, '-R', REPO], { windowsHide: true }).status !== 0) show('gh', ['release', 'create', tag, '--draft', '--title', `studio5 internal test ${next.run}`, '--notes', 'Internal test, do not publish', '-R', REPO]);
    if (files.length) show('gh', ['release', 'upload', tag, ...files, '--clobber', '-R', REPO]);
    say(code === 0 ? `${next.run} 拍完，已传给 Claude` : `${next.run} 没拍完，已把原因传给 Claude`);
    // Signing in needs the owner; the window that started this loop handles it.
    if (code === 3) { process.exitCode = 3; break; }
  }
}
