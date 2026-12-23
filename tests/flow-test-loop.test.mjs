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
  assert.equal(line, '2026-12-23T12:00:00.000Z | shooting | run=lash-3 | points=48/1000 | steps=2 | last=A1');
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
