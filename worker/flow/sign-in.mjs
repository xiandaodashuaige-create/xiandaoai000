// Opens one Chrome profile where the owner can see it, so he can sign in to
// Flow himself, and waits until he closes that window.
//   node worker/flow/sign-in.mjs <profile folder>
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { chromePath, HOME } from './flow-tabs.mjs';

const profile = path.resolve(process.argv[2] ?? '');
if (!process.argv[2]) { console.error('no profile'); process.exit(2); }

// Filming keeps Chrome off screen and Chrome remembers that place, so an older
// window of this same profile may be open where nobody can see it. Only
// processes that name exactly this profile folder are closed, politely first.
const find = "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | Where-Object { $_.CommandLine -match ('user-data-dir=\"?' + [regex]::Escape($env:SIGNIN_PROFILE) + '(\"|\\s|$)') }";
if (process.platform === 'win32') {
  spawnSync('powershell', ['-NoProfile', '-Command', `$found = @(${find}); foreach ($p in $found) { $w = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue; if ($w) { [void]$w.CloseMainWindow() } }; if ($found.Count) { Start-Sleep 12; foreach ($p in @(${find})) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }; Start-Sleep 1 }`],
    { windowsHide: true, timeout: 60_000, env: { ...process.env, SIGNIN_PROFILE: profile } });
}
const child = spawn(chromePath(), [`--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--hide-crash-restore-bubble',
  '--disable-background-mode', '--window-position=80,40', '--window-size=1200,820', '--new-window', HOME], { stdio: 'ignore' });
process.exitCode = await new Promise((resolve) => { child.once('error', () => resolve(1)); child.once('exit', () => resolve(0)); });
// The process started here may hand over to another one of the same profile, and
// Chrome needs a moment after its window closes to save the sign-in.
for (let open = process.platform === 'win32'; open;) {
  const { status, stdout } = spawnSync('powershell', ['-NoProfile', '-Command', `@(${find}).Count`], { encoding: 'utf8', windowsHide: true, timeout: 60_000, env: { ...process.env, SIGNIN_PROFILE: profile } });
  open = status === 0 && Number(stdout) > 0;
  if (open) await new Promise((resolve) => { setTimeout(resolve, 2000); });
}
