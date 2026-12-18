-- Flow 出片（创16 本地 Google Flow 执行器）专用工单模式，仅内部测试。
-- 只新增 workflow_mode = 'flow_video'：这类工单留在本地队列（execution_target='local'），
-- 由创16 的 Flow 执行器用 video_agent_claim_flow_job 领取；
-- 现有 remix / ai_hybrid / image_poster 三种模式的路由与云端处理完全不变。

alter table public.video_agent_jobs drop constraint if exists video_agent_jobs_workflow_mode_check;
alter table public.video_agent_jobs
  add constraint video_agent_jobs_workflow_mode_check
  check (workflow_mode in ('remix','ai_hybrid','image_poster','flow_video'));

create or replace function public.video_agent_provider_create_job(p_access text, p_tenant_id text, p_external_project_id text, p_conversation_session_id text, p_correlation_id text, p_idempotency_key text, p_brief text, p_workflow_mode text default 'ai_hybrid'::text, p_output_count integer default 1, p_provider text default null::text, p_model text default null::text, p_estimated_cost numeric default null::numeric)
 returns video_agent_jobs
 language plpgsql
 security definer
 set search_path to 'pg_catalog', 'public', 'private'
as $function$
declare project_row public.video_agent_projects;
declare existing public.video_agent_jobs;
declare v public.video_agent_jobs;
declare locked_brief text;
begin
  if not public.video_agent_check_access(p_access) then raise exception 'unauthorized' using errcode='28000'; end if;
  if p_workflow_mode not in ('remix','ai_hybrid','image_poster','flow_video') then raise exception 'invalid_workflow_mode'; end if;
  if length(trim(coalesce(p_tenant_id,'')))=0 or length(trim(coalesce(p_external_project_id,'')))=0 or length(trim(coalesce(p_idempotency_key,'')))=0 then
    raise exception 'missing_scope_or_idempotency_key';
  end if;
  select * into existing from public.video_agent_jobs
    where external_tenant_id=trim(p_tenant_id) and idempotency_key=trim(p_idempotency_key);
  if existing.id is not null then return existing; end if;
  select * into project_row from public.video_agent_projects
    where external_tenant_id=trim(p_tenant_id) and external_project_id=trim(p_external_project_id) and status='active';
  if project_row.id is null then raise exception 'project_not_found_in_tenant'; end if;

  locked_brief := concat_ws(E'\n',
    '【A3客户资料墙｜严格租户隔离】',
    '租户：' || project_row.external_tenant_id,
    '项目：' || project_row.external_project_id || ' / ' || project_row.project_name,
    '客户：' || coalesce(project_row.client_name,'未填写'),
    '业务类型：' || project_row.business_type,
    '业务说明：' || coalesce(project_row.business_summary,'未填写'),
    '目标客户：' || coalesce(project_row.target_audience,'未填写'),
    '准确价格/优惠/事实：' || coalesce(project_row.offer_facts,'未填写'),
    '行动引导：' || coalesce(project_row.cta,'未填写'),
    '语言：' || project_row.default_language,
    '必须出现：' || coalesce(project_row.must_include,'无'),
    '禁止出现：' || coalesce(project_row.must_exclude,'无'),
    '已学习偏好：' || coalesce(nullif(project_row.learned_preferences,''),'暂无'),
    '硬规则：只能读取当前 tenantId + projectId 的素材、事实、反馈和版本；不得跨项目推断或复用。',
    E'\n【本次制作需求】',trim(coalesce(p_brief,''))
  );

  insert into public.video_agent_jobs(
    video_project_id,external_tenant_id,external_project_id,conversation_session_id,correlation_id,idempotency_key,
    provider,model,estimated_cost,workflow_mode,project_name,brief,output_count,status,progress,stage,execution_target
  ) values (
    project_row.id,trim(p_tenant_id),trim(p_external_project_id),nullif(trim(coalesce(p_conversation_session_id,'')),''),
    nullif(trim(coalesce(p_correlation_id,'')),''),trim(p_idempotency_key),nullif(trim(coalesce(p_provider,'')),''),
    nullif(trim(coalesce(p_model,'')),''),p_estimated_cost,p_workflow_mode,project_row.project_name,locked_brief,
    greatest(1,least(3,coalesce(p_output_count,1))),'uploading',2,'等待A3上传当前项目素材',
    case when p_workflow_mode='flow_video' then 'local' else 'cloud' end
  ) returning * into v;
  return v;
end
$function$;

-- 旧的本地视频工厂不再领 Flow 工单
create or replace function public.video_agent_claim_next_job(p_access text, p_worker_id text)
returns public.video_agent_jobs
language plpgsql
security definer
set search_path = pg_catalog, public, private
as $$
declare v public.video_agent_jobs;
begin
  if not public.video_agent_check_access(p_access) then raise exception 'unauthorized' using errcode='28000'; end if;
  select * into v
  from public.video_agent_jobs
  where status='queued' and execution_target in ('auto','local') and workflow_mode<>'flow_video'
  order by created_at asc
  for update skip locked
  limit 1;
  if v.id is null then return null; end if;
  update public.video_agent_jobs
     set status='processing', progress=8, stage='本地视频工厂已自动领取',
         worker_id=p_worker_id, claimed_at=now(), heartbeat_at=now(),
         attempt_count=attempt_count+1, updated_at=now()
   where id=v.id
   returning * into v;
  return v;
end
$$;

-- 创16 Flow 执行器专用领取：只领 flow_video
create or replace function public.video_agent_claim_flow_job(p_access text, p_worker_id text)
returns public.video_agent_jobs
language plpgsql
security definer
set search_path = pg_catalog, public, private
as $$
declare v public.video_agent_jobs;
begin
  if not public.video_agent_check_access(p_access) then raise exception 'unauthorized' using errcode='28000'; end if;
  select * into v
  from public.video_agent_jobs
  where status='queued' and workflow_mode='flow_video'
  order by created_at asc
  for update skip locked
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
