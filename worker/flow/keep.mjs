// Keeps the order worker running, hidden, from sign-in on. Settings come from
// flow-runner/worker-env.json; the log is flow-runner/worker5.log.
import { spawn } from 'node:child_process';
import { mkdirSync, openSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const runner = process.argv[2];
if (!runner) process.exit(2);
const settings = JSON.parse(readFileSync(path.join(runner, 'worker-env.json'), 'utf8'));
// Only one keeper works: the one started last.
const owner = path.join(runner, 'worker5.owner');
const me = `${process.pid}-${Date.now()}`;
mkdirSync(runner, { recursive: true });
writeFileSync(owner, me);
const replaced = () => readFileSync(owner, 'utf8') !== me;
const logFile = path.join(runner, 'worker5.log');
while (!replaced()) {
  try { if (statSync(logFile).size > 5_000_000) renameSync(logFile, `${logFile}.old`); } catch { /* first start */ }
  const out = openSync(logFile, 'a');
  const began = Date.now();
  const code = await new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(HERE, 'flow-worker.mjs')], { cwd: path.join(HERE, '..', '..'), windowsHide: true, stdio: ['ignore', out, out], env: { ...process.env, ...settings, FLOW_RUNNER_DIR: runner } });
    const watch = setInterval(() => { if (replaced()) child.kill(); }, 5000);
    const end = (value) => { clearInterval(watch); resolve(value); };
    child.on('error', () => end(1));
    child.on('close', end);
  });
  if (replaced()) break;
  // An update starts at once; a crash waits, so it can not spin.
  await new Promise((resolve) => setTimeout(resolve, code === 0 && Date.now() - began > 5000 ? 1000 : 60_000));
}
