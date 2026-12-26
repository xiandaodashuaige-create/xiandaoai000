// Run once on the shooting computer: the order worker with the studio5 engine
// takes over from the earlier one and starts by itself at every sign-in.
//   node worker/flow/install.mjs <flow-runner folder>        (install)
//   node worker/flow/install.mjs <flow-runner folder> --undo (back to the earlier one)
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The start-up file: hidden, no window, survives spaces in paths. */
export const startFile = (node, keep, runner) => `@echo off\r\npowershell -NoProfile -WindowStyle Hidden -Command "Start-Process -WindowStyle Hidden -FilePath '${node}' -ArgumentList '\\"${keep}\\" \\"${runner}\\"' -WorkingDirectory '${runner}'"\r\n`;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const runner = path.resolve(process.argv[2] ?? '');
  const undo = process.argv.includes('--undo');
  const startup = path.join(process.env.APPDATA ?? '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'lulian-flow-all-hidden.cmd');
  const backup = path.join(runner, 'lulian-flow-all-hidden.v4.cmd');
  const stop = (why) => { console.error(`没有安装：${why}`); process.exit(1); };
  if (!existsSync(path.join(runner, 'flow-runner.mjs'))) stop('找不到 flow-runner 文件夹');
  const powershell = (text) => spawnSync('powershell', ['-NoProfile', '-Command', text], { encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  if (!undo && readdirSync(path.join(runner, 'jobs')).length) stop('旧程序正在拍一条片子，等它拍完再装');
  if (undo) {
    if (!existsSync(backup)) stop('没有旧的启动文件可以还原');
    writeFileSync(path.join(runner, 'worker5.owner'), 'stopped');
    copyFileSync(backup, startup);
  } else {
    if (!process.env.FLOW_ACCOUNTS || !process.env.FLOW_PROFILES) stop('缺少拍摄账号设置');
    writeFileSync(path.join(runner, 'worker-env.json'), JSON.stringify(Object.fromEntries(['FLOW_WORKER_NAME', 'FLOW_ACCOUNTS', 'FLOW_PROFILES', 'FLOW_VOICE_SAMPLE'].filter((name) => process.env[name]).map((name) => [name, process.env[name]])), null, 1));
    if (existsSync(startup) && !existsSync(backup)) copyFileSync(startup, backup);
    // Only the two earlier programs, recognised by their exact command.
    powershell("Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -match 'node(\\.exe)?\"?\\s+(watcher|flow-worker)\\.mjs\\s*$' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }");
    writeFileSync(startup, startFile(process.execPath, path.join(HERE, 'keep.mjs'), runner));
  }
  spawn('cmd', ['/c', startup], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  console.log(undo ? '已还原成旧程序。' : '装好了。以后开机登录 Windows 就会自动领单拍片，不用再开窗口。');
}
