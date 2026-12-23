import assert from 'node:assert/strict';
import test from 'node:test';
import { decide, LIMITS } from '../worker/flow/test-loop.mjs';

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
