import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import handler, { cronAuthorised } from '../api/video-worker.mjs';

const edge = await readFile(new URL('../supabase/functions/video-agent-v0/index.ts', import.meta.url), 'utf8');

test('#3808 edge function never kicks the worker through the CDN-fronted www host', () => {
  assert.doesNotMatch(edge, /fetch\(\s*["'`]https:\/\/www\.xiandaoai\.com/);
  assert.match(edge, /const CLOUD_WORKER_URL = Deno\.env\.get\("CLOUD_WORKER_URL"\) \|\| "https:\/\/xiandaoai000\.vercel\.app\/api\/video-worker"/);
});

test('#3808 every cloud trigger goes through kickCloudWorker, which logs non-2xx replies', () => {
  const direct = edge.match(/fetch\(CLOUD_WORKER_URL/g) || [];
  assert.equal(direct.length, 1, 'only the helper may call fetch(CLOUD_WORKER_URL)');
  const kicks = edge.match(/kickCloudWorker\(access, "/g) || [];
  assert.equal(kicks.length, 5);
  const helper = edge.slice(edge.indexOf('function kickCloudWorker'), edge.indexOf('function kickCloudWorker') + 600);
  assert.match(helper, /if \(!response\.ok\) console\.error\("cloud_worker_trigger_rejected"/);
});

test('#3808 vercel cron hits the worker every minute', async () => {
  const config = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.deepEqual(config.crons, [{ path: '/api/video-worker', schedule: '* * * * *' }]);
});

test('#3808 cron auth: needs a configured secret of 16+ chars and exact bearer match', () => {
  const secret = 'abcdefghijklmnop1234';
  assert.equal(cronAuthorised({ headers: { authorization: `Bearer ${secret}` } }, { CRON_SECRET: secret }), true);
  assert.equal(cronAuthorised({ headers: { authorization: 'Bearer wrong-wrong-wrong-x' } }, { CRON_SECRET: secret }), false);
  assert.equal(cronAuthorised({ headers: {} }, { CRON_SECRET: secret }), false);
  assert.equal(cronAuthorised({ headers: { authorization: 'Bearer short' } }, { CRON_SECRET: 'short' }), false);
  assert.equal(cronAuthorised({ headers: { authorization: 'Bearer ' } }, {}), false);
});

test('#3808 unauthenticated GET without cron secret stays a harmless status probe', async () => {
  const saved = process.env.CRON_SECRET;
  const savedAccess = process.env.VIDEO_AGENT_ACCESS;
  delete process.env.CRON_SECRET;
  process.env.VIDEO_AGENT_ACCESS = 'test-access-code';
  let status = 0; let body;
  const res = { status(code) { status = code; return this; }, json(payload) { body = payload; return this; } };
  await handler({ method: 'GET', headers: { authorization: 'Bearer anything-anything' } }, res);
  if (saved !== undefined) process.env.CRON_SECRET = saved;
  if (savedAccess === undefined) delete process.env.VIDEO_AGENT_ACCESS; else process.env.VIDEO_AGENT_ACCESS = savedAccess;
  assert.equal(status, 200);
  assert.deepEqual(body, { ok: true, worker: 'VERCEL-CREATIVE-V2' });
});

test('#3808 authorised cron tick claims at most one job per invocation', async () => {
  const saved = { ...process.env };
  const secret = 'cron-secret-for-tests-1234';
  Object.assign(process.env, {
    CRON_SECRET: secret, VIDEO_AGENT_ACCESS: 'test-access-code',
    SUPABASE_URL: 'https://example.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'pk_test',
  });
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { calls.push(String(url)); return new Response('null', { status: 200 }); };
  let status = 0; let body;
  const res = { status(code) { status = code; return this; }, json(payload) { body = payload; return this; } };
  try {
    await handler({ method: 'GET', headers: { authorization: `Bearer ${secret}` } }, res);
  } finally {
    globalThis.fetch = realFetch;
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
  assert.equal(status, 200);
  assert.deepEqual(body, { ok: true, source: 'cron', claimed: 0 });
  assert.deepEqual(calls, ['https://example.supabase.co/rest/v1/rpc/video_agent_claim_cloud_job']);
});

test('#3808 worker 500 replies carry only a reason code', async () => {
  const src = await readFile(new URL('../api/video-worker.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /res\.status\(500\)\.json\(\{ error: error instanceof Error/);
  assert.doesNotMatch(src, /CRON_MAX_JOBS/);
});
