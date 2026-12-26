-- Several shooting computers take Flow orders at the same time (Owner 2026-12-24).
-- Each computer keeps the memory and the clips of the customers it films for, so
-- a customer stays with one computer while that computer is on; other customers
-- are filmed on the others at the same time. Changes go before new films.

create table if not exists private.video_flow_workers (
  worker_id text primary key,
  seen_at timestamptz not null default now()
);
revoke all on private.video_flow_workers from public;

create index if not exists video_agent_jobs_flow_customer_idx
  on public.video_agent_jobs (external_tenant_id, external_project_id, claimed_at desc)
  where workflow_mode = 'flow_video' and claimed_at is not null;

create or replace function public.video_agent_claim_flow_job(p_access text, p_worker_id text)
returns public.video_agent_jobs
language plpgsql
security definer
set search_path = pg_catalog, public, private
as $$
declare v public.video_agent_jobs;
begin
  if not public.video_agent_check_access(p_access) then raise exception 'unauthorized' using errcode='28000'; end if;
  if coalesce(p_worker_id,'') !~ '^[A-Za-z0-9-]{3,40}$' then raise exception 'invalid_worker_id'; end if;

  insert into private.video_flow_workers as w (worker_id, seen_at) values (p_worker_id, now())
  on conflict (worker_id) do update set seen_at = excluded.seen_at;

  -- One claim at a time: two first orders of a new customer must not be split.
  perform pg_advisory_xact_lock(hashtext('video_agent_claim_flow_job'));

  select j.* into v
  from public.video_agent_jobs j
  left join lateral (
    -- A change belongs to the computer that has the film; anything else to the
    -- one that filmed for this customer last.
    select o.worker_id
    from public.video_agent_jobs o
    where o.workflow_mode = 'flow_video' and o.claimed_at is not null and o.id <> j.id
      and j.external_tenant_id is not null
      and o.external_tenant_id = j.external_tenant_id
      and o.external_project_id = j.external_project_id
    order by (o.id = j.parent_job_id) desc nulls last, o.claimed_at desc
    limit 1
  ) home on true
  where j.status = 'queued' and j.workflow_mode = 'flow_video'
    and (
      home.worker_id is null
      or home.worker_id = p_worker_id
      -- A computer that has not been heard of for ten minutes gives its customers up.
      or not (
        exists (select 1 from private.video_flow_workers w
                 where w.worker_id = home.worker_id and w.seen_at > now() - interval '10 minutes')
        or exists (select 1 from public.video_agent_jobs b
                    where b.worker_id = home.worker_id and b.workflow_mode = 'flow_video'
                      and b.status = 'processing' and b.heartbeat_at > now() - interval '10 minutes')
      )
    )
  order by (j.revision_prompt is not null) desc, j.created_at asc
  for update of j skip locked
  limit 1;

  if v.id is null then return null; end if;
  update public.video_agent_jobs
     set status='processing', progress=8, stage='Flow 出片员工已接单',
         worker_id=p_worker_id, claimed_at=now(), heartbeat_at=now(),
         attempt_count=attempt_count+1, updated_at=now()
   where id=v.id
   returning * into v;
  return v;
end
$$;

revoke all on function public.video_agent_claim_flow_job(text, text) from public;
grant execute on function public.video_agent_claim_flow_job(text, text) to anon, authenticated, service_role;
