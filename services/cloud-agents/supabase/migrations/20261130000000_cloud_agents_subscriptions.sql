-- Additive migration for Gyro subscription-backed Cloud Agents:
-- Two-bucket hour accounting (monthly period_seconds burning before non-expiring
-- topup_seconds) and atomic per-user concurrency caps (1 on Cloud, 4 on Pro).

alter table cloud_agents.hour_balance
  add column if not exists period_seconds bigint not null default 0 check (period_seconds >= 0),
  add column if not exists period_expires_at timestamptz,
  add column if not exists topup_seconds bigint not null default 0 check (topup_seconds >= 0),
  add column if not exists reserved_period_seconds bigint not null default 0 check (reserved_period_seconds >= 0 and reserved_period_seconds <= period_seconds),
  add column if not exists reserved_topup_seconds bigint not null default 0 check (reserved_topup_seconds >= 0 and reserved_topup_seconds <= topup_seconds),
  add column if not exists max_concurrent_runs integer not null default 1 check (max_concurrent_runs >= 0);

update cloud_agents.hour_balance
  set topup_seconds = seconds,
      reserved_topup_seconds = reserved_seconds
  where period_seconds = 0 and topup_seconds = 0 and seconds > 0;

alter table cloud_agents.cloud_runs
  add column if not exists reserved_period_seconds integer not null default 0 check (reserved_period_seconds >= 0),
  add column if not exists reserved_topup_seconds integer not null default 0 check (reserved_topup_seconds >= 0);

alter table cloud_agents.usage_ledger
  drop constraint if exists usage_ledger_kind_check;
alter table cloud_agents.usage_ledger
  add constraint usage_ledger_kind_check
  check (kind in ('reserve','charge','release','topup','period_grant','period_expire','topup_revoke','period_revoke'));

create or replace function public.cloud_agents_rpc(p_action text, p_user_id uuid, p_run_id uuid default null, p_data jsonb default '{}')
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  r cloud_agents.cloud_runs%rowtype;
  b cloud_agents.hour_balance%rowtype;
  enabled boolean;
  amount integer;
  charged integer;
  charged_period integer;
  charged_topup integer;
  avail_period bigint;
  avail_topup bigint;
  res_period integer;
  res_topup integer;
  expired_unreserved bigint;
  clawback bigint;
  active_runs integer;
  max_runs integer;
  ended timestamptz;
begin
  select c.enabled into enabled from cloud_agents.control c where c.id;
  if p_action = 'stale' then
    return coalesce((select jsonb_agg(to_jsonb(s) - 'request') from
      (select * from cloud_agents.cloud_runs where
        (status = 'queued' and updated_at < now() - interval '2 minutes') or
        (status = 'running' and deadline_at < now() - interval '1 minute')
       order by updated_at limit 100) s), '[]'::jsonb);
  end if;
  if p_user_id is null then return jsonb_build_object('error','invalid_request'); end if;
  if p_action = 'control' then return jsonb_build_object('enabled',coalesce(enabled,false)); end if;
  insert into cloud_agents.users(id) values (p_user_id) on conflict do nothing;
  insert into cloud_agents.hour_balance(user_id) values (p_user_id) on conflict do nothing;
  if p_action = 'balance' then
    select * into b from cloud_agents.hour_balance where user_id = p_user_id;
    if b.period_expires_at is not null and b.period_expires_at <= now() then
      return to_jsonb(b) || jsonb_build_object(
        'period_seconds', b.reserved_period_seconds,
        'seconds', b.reserved_period_seconds + b.topup_seconds,
        'hour_balance', ((b.reserved_period_seconds + b.topup_seconds - b.reserved_seconds)::numeric / 3600)
      );
    end if;
    return to_jsonb(b);
  elsif p_action = 'list' then
    return coalesce((select jsonb_agg(to_jsonb(s) - 'request') from
      (select * from cloud_agents.cloud_runs where user_id = p_user_id order by created_at desc limit 100) s), '[]'::jsonb);
  elsif p_action = 'get' then
    select * into r from cloud_agents.cloud_runs where id = p_run_id and user_id = p_user_id;
    if not found then return jsonb_build_object('error','not_found'); end if;
    return to_jsonb(r) - 'request';
  end if;

  -- All mutations lock balance first, then run, including settlement.
  select * into b from cloud_agents.hour_balance where user_id = p_user_id for update;

  -- Expire stale unreserved period seconds before any mutation.
  if b.period_expires_at is not null and b.period_expires_at <= now() and b.period_seconds > b.reserved_period_seconds then
    expired_unreserved := b.period_seconds - b.reserved_period_seconds;
    update cloud_agents.hour_balance
      set period_seconds = reserved_period_seconds,
          seconds = reserved_period_seconds + topup_seconds
      where user_id = p_user_id
      returning * into b;
    insert into cloud_agents.usage_ledger(user_id, kind, seconds)
      values (p_user_id, 'period_expire', least(expired_unreserved, 2147483647)::integer);
  end if;

  if p_action in ('topup', 'grant_topup') then
    amount := (p_data->>'seconds')::integer;
    if amount is null or amount <= 0 or p_data->>'reference' is null then return jsonb_build_object('error','invalid_request'); end if;
    insert into cloud_agents.usage_ledger(id,user_id,kind,seconds)
      values ((p_data->>'reference')::uuid,p_user_id,'topup',amount) on conflict (id) do nothing;
    if found then
      update cloud_agents.hour_balance
        set topup_seconds = topup_seconds + amount,
            seconds = period_seconds + topup_seconds + amount
        where user_id = p_user_id;
    end if;
    return (select to_jsonb(h) from cloud_agents.hour_balance h where user_id = p_user_id);
  elsif p_action = 'grant_period' then
    amount := (p_data->>'seconds')::integer;
    max_runs := coalesce((p_data->>'max_concurrent_runs')::integer, b.max_concurrent_runs);
    if amount is null or amount < 0 or max_runs < 0 or p_data->>'reference' is null or p_data->>'expires_at' is null then
      return jsonb_build_object('error','invalid_request');
    end if;
    insert into cloud_agents.usage_ledger(id,user_id,kind,seconds)
      values ((p_data->>'reference')::uuid,p_user_id,'period_grant',amount) on conflict (id) do nothing;
    if found then
      update cloud_agents.hour_balance
        set period_seconds = greatest(reserved_period_seconds, amount),
            period_expires_at = (p_data->>'expires_at')::timestamptz,
            max_concurrent_runs = max_runs,
            seconds = greatest(reserved_period_seconds, amount) + topup_seconds
        where user_id = p_user_id;
    end if;
    return (select to_jsonb(h) from cloud_agents.hour_balance h where user_id = p_user_id);
  elsif p_action = 'revoke_period' then
    if p_data->>'reference' is null then return jsonb_build_object('error','invalid_request'); end if;
    clawback := greatest(0, b.period_seconds - b.reserved_period_seconds);
    insert into cloud_agents.usage_ledger(id,user_id,kind,seconds)
      values ((p_data->>'reference')::uuid,p_user_id,'period_revoke',least(clawback, 2147483647)::integer) on conflict (id) do nothing;
    if found then
      update cloud_agents.hour_balance
        set period_seconds = reserved_period_seconds,
            period_expires_at = now(),
            max_concurrent_runs = coalesce((p_data->>'max_concurrent_runs')::integer, 0),
            seconds = reserved_period_seconds + topup_seconds
        where user_id = p_user_id;
    end if;
    return (select to_jsonb(h) from cloud_agents.hour_balance h where user_id = p_user_id);
  elsif p_action = 'revoke_topup' then
    amount := (p_data->>'seconds')::integer;
    if amount is null or amount <= 0 or p_data->>'reference' is null then return jsonb_build_object('error','invalid_request'); end if;
    clawback := least(amount, greatest(0, b.topup_seconds - b.reserved_topup_seconds));
    insert into cloud_agents.usage_ledger(id,user_id,kind,seconds)
      values ((p_data->>'reference')::uuid,p_user_id,'topup_revoke',clawback::integer) on conflict (id) do nothing;
    if found then
      update cloud_agents.hour_balance
        set topup_seconds = topup_seconds - clawback,
            seconds = period_seconds + (topup_seconds - clawback)
        where user_id = p_user_id;
    end if;
    return (select to_jsonb(h) from cloud_agents.hour_balance h where user_id = p_user_id);
  end if;

  select * into r from cloud_agents.cloud_runs where id = p_run_id and user_id = p_user_id for update;
  if p_action = 'reserve' then
    if found then
      if r.request <> p_data then return jsonb_build_object('error','conflict'); end if;
      return to_jsonb(r) - 'request';
    end if;
    if not coalesce(enabled,false) then return jsonb_build_object('error','disabled'); end if;
    amount := (p_data->>'cap_seconds')::integer;
    if amount is null or amount not between 60 and 3600 then return jsonb_build_object('error','invalid_request'); end if;
    max_runs := coalesce((p_data->>'max_concurrent_runs')::integer, b.max_concurrent_runs);
    if max_runs <= 0 then return jsonb_build_object('error','subscription_required'); end if;
    select count(*) into active_runs from cloud_agents.cloud_runs where user_id = p_user_id and status in ('queued','running');
    if active_runs >= max_runs then return jsonb_build_object('error','concurrency_limit'); end if;
    avail_period := b.period_seconds - b.reserved_period_seconds;
    avail_topup := b.topup_seconds - b.reserved_topup_seconds;
    if avail_period + avail_topup < amount then return jsonb_build_object('error','insufficient_hours'); end if;
    if exists (select 1 from cloud_agents.cloud_runs where id = p_run_id) then return jsonb_build_object('error','conflict'); end if;
    res_period := least(avail_period, amount)::integer;
    res_topup := amount - res_period;
    insert into cloud_agents.cloud_runs(id,user_id,status,repo,branch,result_branch,task,provider,model,cap_seconds,idle_seconds,reserved_seconds,reserved_period_seconds,reserved_topup_seconds,request)
      values(p_run_id,p_user_id,'queued',p_data->>'repo',p_data->>'branch',p_data->>'result_branch',p_data->>'task',p_data->>'provider',p_data->>'model',amount,(p_data->>'idle_seconds')::integer,amount,res_period,res_topup,p_data)
      returning * into r;
    update cloud_agents.hour_balance
      set reserved_period_seconds = reserved_period_seconds + res_period,
          reserved_topup_seconds = reserved_topup_seconds + res_topup,
          reserved_seconds = reserved_seconds + amount
      where user_id = p_user_id;
    insert into cloud_agents.usage_ledger(user_id,run_id,segment,kind,seconds) values(p_user_id,r.id,r.segment,'reserve',amount);
  elsif r.id is null then return jsonb_build_object('error','not_found');
  elsif p_action = 'activate' then
    if r.status = 'running' then return to_jsonb(r) - 'request'; end if;
    if r.status <> 'queued' or not coalesce(enabled,false) then return jsonb_build_object('error','invalid_state'); end if;
    update cloud_agents.cloud_runs set status='running', activated_at=now(), deadline_at=now()+reserved_seconds * interval '1 second', updated_at=now()
      where id=r.id returning * into r;
  elsif p_action = 'resume' then
    if r.status in ('queued','running') then return to_jsonb(r) - 'request'; end if;
    if r.status <> 'waiting' or not coalesce(enabled,false) then return jsonb_build_object('error','invalid_state'); end if;
    amount := r.cap_seconds - r.used_seconds;
    if amount <= 0 then return jsonb_build_object('error','cap_reached'); end if;
    max_runs := coalesce((p_data->>'max_concurrent_runs')::integer, b.max_concurrent_runs);
    if max_runs <= 0 then return jsonb_build_object('error','subscription_required'); end if;
    select count(*) into active_runs from cloud_agents.cloud_runs where user_id = p_user_id and status in ('queued','running');
    if active_runs >= max_runs then return jsonb_build_object('error','concurrency_limit'); end if;
    avail_period := b.period_seconds - b.reserved_period_seconds;
    avail_topup := b.topup_seconds - b.reserved_topup_seconds;
    if avail_period + avail_topup < amount then return jsonb_build_object('error','insufficient_hours'); end if;
    res_period := least(avail_period, amount)::integer;
    res_topup := amount - res_period;
    update cloud_agents.hour_balance
      set reserved_period_seconds = reserved_period_seconds + res_period,
          reserved_topup_seconds = reserved_topup_seconds + res_topup,
          reserved_seconds = reserved_seconds + amount
      where user_id = p_user_id;
    update cloud_agents.cloud_runs
      set status='queued',reason=null,segment=segment+1,reserved_seconds=amount,reserved_period_seconds=res_period,reserved_topup_seconds=res_topup,activated_at=null,deadline_at=null,updated_at=now()
      where id=r.id returning * into r;
    insert into cloud_agents.usage_ledger(user_id,run_id,segment,kind,seconds) values(p_user_id,r.id,r.segment,'reserve',amount);
  elsif p_action = 'settle' then
    if (p_data->>'segment')::integer <> r.segment then return jsonb_build_object('error','conflict'); end if;
    if r.reserved_seconds = 0 then
      if r.status = 'waiting' and p_data->>'status' = 'cancelled' then
        update cloud_agents.cloud_runs set status='cancelled',reason='user_stop',updated_at=now() where id=r.id returning * into r;
      end if;
      return to_jsonb(r) - 'request';
    end if;
    if p_data->>'status' not in ('done','failed','cancelled','waiting','blocked') then return jsonb_build_object('error','invalid_state'); end if;
    ended := least(coalesce((p_data->>'ended_at')::timestamptz,now()),now());
    charged := case when r.activated_at is null then 0 else least(r.reserved_seconds,greatest(0,ceil(extract(epoch from ended-r.activated_at))::integer)) end;
    charged_period := least(r.reserved_period_seconds, charged);
    charged_topup := charged - charged_period;
    update cloud_agents.hour_balance
      set period_seconds = period_seconds - charged_period,
          topup_seconds = topup_seconds - charged_topup,
          seconds = (period_seconds - charged_period) + (topup_seconds - charged_topup),
          reserved_period_seconds = reserved_period_seconds - r.reserved_period_seconds,
          reserved_topup_seconds = reserved_topup_seconds - r.reserved_topup_seconds,
          reserved_seconds = reserved_seconds - r.reserved_seconds
      where user_id = p_user_id;
    insert into cloud_agents.usage_ledger(user_id,run_id,segment,kind,seconds) values
      (p_user_id,r.id,r.segment,'charge',charged),
      (p_user_id,r.id,r.segment,'release',r.reserved_seconds-charged);
    update cloud_agents.cloud_runs
      set status=p_data->>'status',reason=p_data->>'reason',used_seconds=used_seconds+charged,reserved_seconds=0,reserved_period_seconds=0,reserved_topup_seconds=0,updated_at=now()
      where id=r.id returning * into r;
  else return jsonb_build_object('error','invalid_action');
  end if;
  return to_jsonb(r) - 'request';
end;
$$;
revoke all on function public.cloud_agents_rpc(text,uuid,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.cloud_agents_rpc(text,uuid,uuid,jsonb) to service_role;
