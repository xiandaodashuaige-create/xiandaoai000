import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const migration = readFileSync(new URL('../supabase/migrations/20261224091500_flow_several_computers.sql', import.meta.url), 'utf8');

test('two shooting computers share the orders, one customer stays with one computer', async () => {
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role; create schema private;
create table public.video_agent_jobs(id uuid primary key default gen_random_uuid(), status text, workflow_mode text default 'flow_video', external_tenant_id text, external_project_id text, parent_job_id uuid, revision_prompt text, worker_id text, claimed_at timestamptz, heartbeat_at timestamptz, created_at timestamptz default clock_timestamp(), updated_at timestamptz, progress int, stage text, attempt_count int default 0);
create function public.video_agent_check_access(t text) returns boolean language sql as 'select t=''ok''';`);
  await db.exec(migration);
  await db.exec(migration);
  const claim = async (w, a = 'ok') =>
    (await db.query('select id, worker_id, external_tenant_id t from public.video_agent_claim_flow_job($1,$2)', [a, w])).rows[0];
  const add = async (t, more = {}) =>
    (
      await db.query(
        'insert into video_agent_jobs(status,external_tenant_id,external_project_id,parent_job_id,revision_prompt) values($1,$2,$3,$4,$5) returning id',
        ['queued', t, 'p', more.parent ?? null, more.change ?? null],
      )
    ).rows[0].id;
  const done = (id) => db.query("update video_agent_jobs set status='completed' where id=$1", [id]);
  const a1 = await add('A'),
    a2 = await add('A'),
    b1 = await add('B');
  assert.equal((await claim('CREAT16')).id, a1);
  assert.equal((await claim('HZ-1')).id, b1, 'another customer goes to the other computer at once');
  assert.equal((await claim('HZ-1')).id, null, 'customer A stays with the first computer');
  await done(a1);
  const c = await add('A', { parent: a1, change: '改一句' });
  assert.equal((await claim('CREAT16')).id, c, 'a change goes first');
  assert.equal((await claim('CREAT16')).id, a2);
  const ch = await add('A', { parent: a1, change: 'x' });
  assert.equal((await claim('HZ-1')).id, null);
  await db.exec("update private.video_flow_workers set seen_at=now()-interval '20 min' where worker_id='CREAT16'; ");
  assert.equal((await claim('HZ-1')).id, null, 'still filming: heartbeat counts');
  await db.exec("update video_agent_jobs set heartbeat_at=now()-interval '20 min'");
  assert.equal((await claim('HZ-1')).id, ch, 'a computer that is off gives its customers up');
  await assert.rejects(claim('HZ-1', 'no'), /unauthorized/);
  await assert.rejects(claim('x y'), /invalid_worker/);
});
