import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import handler from '../api/video-worker.mjs';

const migration = await readFile(
  new URL('../supabase/migrations/20261219063006_fail_stale_uploading_cloud_jobs.sql', import.meta.url),
  'utf8',
);

const A3_UPLOADING_STALLED_RE =
  /\b(?:upload(?:ing)?_(?:stalled|timeout|timed_out|interrupted|incomplete|abandoned))\b|上传超时|上传中断|上传卡住|上传未完成/iu;
const D187_FORBIDDEN_QUOTA_RE = /额度|扣费|点数|余额|计费|credit|quota|billing/iu;

test('#3960 stale uploading RPC enforces access check, min threshold, cloud scope, and lock safety', () => {
  const fnBlock = migration.slice(
    migration.indexOf('create or replace function public.video_agent_fail_stale_uploading_jobs'),
    migration.indexOf('create or replace function public.video_agent_claim_cloud_job'),
  );
  assert.match(fnBlock, /video_agent_check_access\(p_access\)/);
  assert.match(fnBlock, /p_stale_minutes is not null and p_stale_minutes < 1/);
  assert.match(fnBlock, /invalid_stale_minutes/);
  assert.match(fnBlock, /status = 'uploading'/);
  assert.match(fnBlock, /execution_target = 'cloud'/);
  assert.match(fnBlock, /workflow_mode in \('image_poster', 'remix', 'ai_hybrid'\)/);
  assert.doesNotMatch(fnBlock, /flow_video/);
  assert.match(fnBlock, /coalesce\(updated_at, created_at\) < now\(\) - make_interval\(mins => v_minutes\)/);
  assert.match(fnBlock, /for update skip locked/);
  assert.match(fnBlock, /and j\.status = 'uploading'/);
  assert.match(fnBlock, /revoke all on function public\.video_agent_fail_stale_uploading_jobs\(text, integer\) from public/);
});

test('#3960 stage and error_message match A3 uploading-stalled detector and comply with D-187', () => {
  const fnBlock = migration.slice(
    migration.indexOf('create or replace function public.video_agent_fail_stale_uploading_jobs'),
    migration.indexOf('create or replace function public.video_agent_claim_cloud_job'),
  );
  const cleanupBlock = migration.slice(
    migration.indexOf('-- One-time bounded cleanup'),
  );
  for (const [label, block] of [['RPC', fnBlock], ['one-time cleanup', cleanupBlock]]) {
    const stageMatch = block.match(/stage\s*=\s*'([^']+)'/);
    const errorMatch = block.match(/error_message\s*=\s*'([^']+)'/);
    assert.ok(stageMatch, `${label} must set stage`);
    assert.ok(errorMatch, `${label} must set error_message`);
    assert.match(stageMatch[1], A3_UPLOADING_STALLED_RE);
    assert.doesNotMatch(stageMatch[1], D187_FORBIDDEN_QUOTA_RE);
    assert.equal(errorMatch[1], 'UPLOAD_STALLED');
    assert.doesNotMatch(errorMatch[1], D187_FORBIDDEN_QUOTA_RE);
  }
});

test('#3960 video_agent_claim_cloud_job sweeps stale uploading jobs (10m) before claiming queued work', () => {
  const claimBlock = migration.slice(
    migration.indexOf('create or replace function public.video_agent_claim_cloud_job'),
    migration.indexOf('-- One-time bounded cleanup'),
  );
  const accessIndex = claimBlock.indexOf('video_agent_check_access(p_access)');
  const sweepIndex = claimBlock.indexOf('perform public.video_agent_fail_stale_uploading_jobs(p_access, 10)');
  const queuedIndex = claimBlock.indexOf("where status='queued'");
  assert.ok(accessIndex > 0);
  assert.ok(sweepIndex > accessIndex, 'access must be checked before stale sweep');
  assert.ok(queuedIndex > sweepIndex, 'stale uploading sweep must run before claiming queued jobs');
});

test('#3960 minute cron invocation triggers video_agent_claim_cloud_job even when no queued job exists', async () => {
  const saved = { ...process.env };
  const secret = 'cron-secret-for-tests-3960';
  Object.assign(process.env, {
    CRON_SECRET: secret,
    VIDEO_AGENT_ACCESS: 'test-access-code',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'pk_test',
  });
  const rpcCalls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    rpcCalls.push({ url: String(url), body: JSON.parse(String(init?.body || '{}')) });
    return new Response('null', { status: 200 });
  };
  let statusCode = 0;
  let payload;
  const res = {
    status(code) { statusCode = code; return this; },
    json(body) { payload = body; return this; },
  };
  try {
    await handler({ method: 'GET', headers: { authorization: `Bearer ${secret}` } }, res);
  } finally {
    globalThis.fetch = realFetch;
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
  assert.equal(statusCode, 200);
  assert.deepEqual(payload, { ok: true, source: 'cron', claimed: 0 });
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].url, 'https://example.supabase.co/rest/v1/rpc/video_agent_claim_cloud_job');
  assert.equal(rpcCalls[0].body.p_access, 'test-access-code');
});
