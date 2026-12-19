-- #3960 / xiandaoai000#68 (D-187): Automatically fail cloud jobs stuck in
-- `uploading` for more than 10 minutes so interrupted uploads never linger
-- indefinitely without reaching `queued` or terminal `failed`.

create index if not exists video_agent_jobs_cloud_uploading_stale_idx
  on public.video_agent_jobs(updated_at, created_at)
  where status = 'uploading'
    and execution_target = 'cloud'
    and workflow_mode in ('image_poster', 'remix', 'ai_hybrid');

create or replace function public.video_agent_fail_stale_uploading_jobs(
  p_access text,
  p_stale_minutes integer default 10
)
returns setof public.video_agent_jobs
language plpgsql
security definer
set search_path = pg_catalog, public, private
as $$
declare
  v_minutes integer;
begin
  if not public.video_agent_check_access(p_access) then
    raise exception 'unauthorized' using errcode = '28000';
  end if;
  if p_stale_minutes is not null and p_stale_minutes < 1 then
    raise exception 'invalid_stale_minutes';
  end if;
  v_minutes := coalesce(p_stale_minutes, 10);

  return query
  update public.video_agent_jobs j
     set status = 'failed',
         progress = 100,
         stage = '上传超时未完成，请重新提交',
         error_message = 'UPLOAD_STALLED',
         updated_at = now()
   where j.id in (
     select id
       from public.video_agent_jobs
      where status = 'uploading'
        and execution_target = 'cloud'
        and workflow_mode in ('image_poster', 'remix', 'ai_hybrid')
        and coalesce(updated_at, created_at) < now() - make_interval(mins => v_minutes)
      order by created_at asc
      for update skip locked
      limit 50
   )
     and j.status = 'uploading'
  returning j.*;
end
$$;

revoke all on function public.video_agent_fail_stale_uploading_jobs(text, integer) from public;
grant execute on function public.video_agent_fail_stale_uploading_jobs(text, integer) to anon, authenticated, service_role;

create or replace function public.video_agent_claim_cloud_job(p_access text, p_worker_id text)
returns public.video_agent_jobs
language plpgsql
security definer
set search_path = pg_catalog, public, private
as $$
declare v public.video_agent_jobs;
begin
  if not public.video_agent_check_access(p_access) then raise exception 'unauthorized' using errcode='28000'; end if;

  -- Sweep orphan cloud uploads (> 10 minutes without submit) on every worker/cron tick.
  perform public.video_agent_fail_stale_uploading_jobs(p_access, 10);

  select * into v
  from public.video_agent_jobs
  where status='queued' and execution_target='cloud'
    and workflow_mode in ('image_poster','remix','ai_hybrid')
  order by created_at asc
  for update skip locked
  limit 1;

  if v.id is null then return null; end if;

  update public.video_agent_jobs
     set status='processing', progress=8, stage='云端创意工厂已自动领取',
         worker_id=p_worker_id, claimed_at=now(), heartbeat_at=now(),
         attempt_count=attempt_count+1, updated_at=now()
   where id=v.id
   returning * into v;
  return v;
end
$$;

-- One-time bounded cleanup of existing cloud jobs already stalled in uploading > 10 minutes.
update public.video_agent_jobs
   set status = 'failed',
       progress = 100,
       stage = '上传超时未完成，请重新提交',
       error_message = 'UPLOAD_STALLED',
       updated_at = now()
 where status = 'uploading'
   and execution_target = 'cloud'
   and workflow_mode in ('image_poster', 'remix', 'ai_hybrid')
   and coalesce(updated_at, created_at) < now() - interval '10 minutes';
