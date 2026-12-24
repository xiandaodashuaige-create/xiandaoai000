import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decide, LIMITS, statusLine } from '../worker/flow/test-loop.mjs';

const state = { finished: (name) => name === 'lash-1', spent: 48, runs: 1, hours: 1 };
test('the test loop runs each named request once and waits otherwise', () => {
  assert.deepEqual(decide({ run: 'lash-3', brief: 'lash' }, state), { run: 'lash-3', brief: 'lash' });
  assert.ok(decide({ run: 'lash-1', brief: 'lash' }, state).wait);
  assert.ok(decide(null, state).wait);
  for (const run of ['../x', 'a b', 'x;del', 'x&y']) assert.ok(decide({ run, brief: 'lash' }, state).wait);
  assert.ok(decide({ run: 'lash-3', brief: '../../secret' }, state).wait);
});
test('the test loop stops at the approved points, run and time limits', () => {
  const request = { run: 'lash-9', brief: 'lash' };
  assert.ok(decide(request, { ...state, spent: LIMITS.points - LIMITS.perRun }).run);
  assert.ok(decide(request, { ...state, spent: LIMITS.points - LIMITS.perRun + 1 }).stop);
  assert.ok(decide(request, { ...state, runs: LIMITS.runs }).stop);
  assert.ok(decide(request, { ...state, hours: LIMITS.hours }).stop);
  assert.ok(decide({ ...request, stop: true }, state).stop);
});
test('the status line says where a run is, and carries no account or path', () => {
  const line = statusLine('shooting', { run: 'lash-3', spent: 48, now: new Date('2026-12-23T12:00:00Z'),
    manifest: { steps: [{ step: 'plan' }, { step: 'A1', account: 'a@b.com', file: 'D:/x' }] } });
  assert.equal(line, '2026-12-23T12:00:00.000Z | shooting | run=lash-3 | points=48/6000 | steps=2 | last=A1');
});
test('the loop reports when it starts, shoots and fails, even if gh is broken', { skip: process.platform === 'win32' }, () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'loop-'));
  const log = path.join(root, 'gh.log');
  const fake = (name, body) => { writeFileSync(path.join(root, name), `#!/bin/sh\n${body}\n`); chmodSync(path.join(root, name), 0o755); };
  const copy = path.join(root, 'repo', 'worker', 'flow');
  execFileSync('mkdir', ['-p', copy]);
  execFileSync('cp', [new URL('../worker/flow/test-loop.mjs', import.meta.url).pathname, copy]);
  writeFileSync(path.join(copy, 'test-request.json'), '{"run":"t-1","brief":"lash"}');
  // Not signed in: the engine exits with 3 and the loop must end with 3 too.
  writeFileSync(path.join(copy, 'studio5.mjs'), 'process.exitCode = 3;');
  fake('git', 'exit 0');
  for (const [body, check] of [[`echo "$@" >> ${log}`, true], ['exit 1', false]]) {
    fake('gh', body);
    assert.throws(() => execFileSync(process.execPath, [path.join(copy, 'test-loop.mjs'), path.join(root, 'out')],
      { env: { ...process.env, PATH: `${root}:${process.env.PATH}` }, stdio: 'pipe', timeout: 20_000 }), { status: 3 });
    if (check) for (const state of ['started', 'shooting', 'needs-sign-in']) assert.match(readFileSync(log, 'utf8'), new RegExp(state));
  }
});
test('a failed run says why, without accounts or folders', () => {
  const line = statusLine('failed', { run: 'x', spent: 0, manifest: { status: 'FAILED', timing: { plan: 90, A1: 118 }, error: 'bad D:\\secret\\a.txt for me@x.com\nsecond | line' } });
  assert.match(line, /time=plan:90s,A1:118s \| error=bad <path> for <mail> second line$/);
});
test('files still arrive when the file host is blocked, and a newer loop takes over with its limits', { skip: process.platform === 'win32' }, () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'loop-'));
  const copy = path.join(root, 'repo', 'worker', 'flow');
  const log = path.join(root, 'gh.log');
  const fake = (name, body) => { writeFileSync(path.join(root, name), `#!/bin/sh\n${body}\n`); chmodSync(path.join(root, name), 0o755); };
  execFileSync('mkdir', ['-p', copy]);
  const loop = path.join(copy, 'test-loop.mjs');
  execFileSync('cp', [new URL('../worker/flow/test-loop.mjs', import.meta.url).pathname, loop]);
  writeFileSync(path.join(copy, 'test-request.json'), '{"run":"t-2","brief":"lash"}');
  writeFileSync(path.join(copy, 'studio5.mjs'), `import fs from 'node:fs'; const out = process.argv[3]; fs.mkdirSync(out, { recursive: true });
    for (const name of ['final.mp4', 'cover.jpg', 'plan.json']) fs.writeFileSync(out + '/' + name, name);
    fs.writeFileSync(out + '/manifest.json', JSON.stringify({ status: 'DONE', steps: [], totalPoints: 5990 }));`);
  // The first pull brings a changed loop; it must replace the running one.
  fake('git', `[ -f ${root}/pulled ] || { touch ${root}/pulled; echo '// newer' >> ${loop}; }`);
  fake('gh', `echo "$@" >> ${log}\ncase "$*" in *"release upload"*) exit 1;; *git/blobs*) echo ${'a'.repeat(40)};; esac`);
  const said = execFileSync(process.execPath, [loop, path.join(root, 'out')], { env: { ...process.env, PATH: `${root}:${process.env.PATH}` }, encoding: 'utf8', timeout: 30_000 });
  assert.match(said, /自动换成新版/);
  assert.match(said, /再拍会超过/); // 5990 points used: the limit still holds
  assert.match(readFileSync(log, 'utf8'), new RegExp(`final\\.mp4=${'a'.repeat(40)}`));
});
test('the sign-in window opens on the screen, before filming, and filming goes on after it closes', { skip: process.platform === 'win32' }, () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'loop-'));
  const copy = path.join(root, 'repo', 'worker', 'flow');
  const log = path.join(root, 'order.log');
  const fake = (name, body) => { writeFileSync(path.join(root, name), `#!/bin/sh\n${body}\n`); chmodSync(path.join(root, name), 0o755); };
  execFileSync('mkdir', ['-p', copy, path.join(root, 'out', 't-0')]);
  for (const name of ['test-loop.mjs', 'sign-in.mjs', 'flow-tabs.mjs']) execFileSync('cp', [new URL(`../worker/flow/${name}`, import.meta.url).pathname, copy]);
  writeFileSync(path.join(root, 'out', 't-0', 'manifest.json'), '{"status":"FAILED","error":"flow_account_not_logged_in"}');
  writeFileSync(path.join(copy, 'test-request.json'), '{"run":"t-1","brief":"lash"}');
  writeFileSync(path.join(copy, 'studio5.mjs'), `import fs from 'node:fs'; fs.appendFileSync('${log}', 'filming\\n'); fs.mkdirSync(process.argv[3], { recursive: true });
    fs.writeFileSync(process.argv[3] + '/manifest.json', JSON.stringify({ status: 'DONE', steps: [], totalPoints: 5990 }));`);
  fake('git', 'exit 0'); fake('gh', 'exit 1');
  fake('chrome', `echo "chrome $@" >> ${log}`);
  execFileSync(process.execPath, [path.join(copy, 'test-loop.mjs'), path.join(root, 'out')],
    { env: { ...process.env, PATH: `${root}:${process.env.PATH}`, FLOW_CHROME: path.join(root, 'chrome'), FLOW_PROFILES: `${root}/p1;${root}/p2` }, stdio: 'pipe', timeout: 30_000 });
  const [first, second] = readFileSync(log, 'utf8').trim().split('\n');
  assert.match(first, /user-data-dir=\S+p1 .*--window-position=80,40/);
  assert.equal(second, 'filming');
});
test('a newly opened window takes over and the older one ends', { skip: process.platform === 'win32' }, () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'loop-'));
  const copy = path.join(root, 'repo', 'worker', 'flow');
  const out = path.join(root, 'out');
  const fake = (name, body) => { writeFileSync(path.join(root, name), `#!/bin/sh\n${body}\n`); chmodSync(path.join(root, name), 0o755); };
  execFileSync('mkdir', ['-p', copy]);
  execFileSync('cp', [new URL('../worker/flow/test-loop.mjs', import.meta.url).pathname, copy]);
  writeFileSync(path.join(copy, 'test-request.json'), '{"run":"t-1","brief":"lash"}');
  // While the old window films, a new one claims the work.
  writeFileSync(path.join(copy, 'studio5.mjs'), `import fs from 'node:fs'; fs.writeFileSync('${out}/loop-owner.json', '{"me":"new"}'); process.exitCode = 3;`);
  fake('git', 'exit 0'); fake('gh', 'exit 1');
  const said = execFileSync(process.execPath, [path.join(copy, 'test-loop.mjs'), out], { env: { ...process.env, PATH: `${root}:${process.env.PATH}`, FLOW_PROFILES: `${root}/p1` }, encoding: 'utf8', timeout: 30_000 });
  assert.match(said, /旧窗口到此结束/);
  assert.doesNotMatch(said, /需要登录/);
});
