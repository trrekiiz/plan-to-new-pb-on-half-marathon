-- Adaptive planning is a reviewable overlay on top of the deterministic base
-- plan. Recommendations retain their evidence and before/after payload so a
-- runner can accept, dismiss, or revert them without rewriting history.
alter table public.coach_recommendations
  add column if not exists recommendation_key text,
  add column if not exists week_start date,
  add column if not exists status text not null default 'proposed',
  add column if not exists base_fingerprint text,
  add column if not exists confidence smallint,
  add column if not exists accepted_at timestamptz,
  add column if not exists dismissed_at timestamptz,
  add column if not exists reverted_at timestamptz,
  add column if not exists updated_at timestamptz not null default now();

update public.coach_recommendations
set updated_at = created_at
where updated_at is distinct from created_at
  and accepted_at is null
  and dismissed_at is null
  and reverted_at is null;

alter table public.coach_recommendations
  drop constraint if exists coach_recommendations_status_check;

alter table public.coach_recommendations
  add constraint coach_recommendations_status_check
  check (status in ('proposed', 'accepted', 'dismissed', 'reverted'));

alter table public.coach_recommendations
  drop constraint if exists coach_recommendations_confidence_check;

alter table public.coach_recommendations
  add constraint coach_recommendations_confidence_check
  check (confidence is null or confidence between 0 and 100);

alter table public.coach_recommendations
  drop constraint if exists coach_recommendations_week_monday_check;

alter table public.coach_recommendations
  add constraint coach_recommendations_week_monday_check
  check (week_start is null or extract(isodow from week_start) = 1);

alter table public.coach_recommendations
  drop constraint if exists coach_recommendations_plan_identity_check;

alter table public.coach_recommendations
  add constraint coach_recommendations_plan_identity_check
  check (
    (
      engine <> 'adaptive-plan'
      and recommendation_key is null
      and week_start is null
      and base_fingerprint is null
    )
    or (
      engine = 'adaptive-plan'
      and recommendation_key is not null
      and pg_catalog.length(recommendation_key) between 8 and 300
      and week_start is not null
      and base_fingerprint ~ '^[0-9a-f]{64}$'
      and confidence is not null
      and jsonb_typeof(inputs) = 'object'
      and jsonb_typeof(recommendation) = 'object'
    )
  );

create unique index if not exists coach_recommendations_user_key_idx
  on public.coach_recommendations (user_id, recommendation_key);

create index if not exists coach_recommendations_user_week_status_idx
  on public.coach_recommendations (user_id, week_start, status, updated_at desc)
  where engine = 'adaptive-plan';

drop trigger if exists coach_recommendations_set_updated_at
on public.coach_recommendations;

create trigger coach_recommendations_set_updated_at
before update on public.coach_recommendations
for each row execute function public.sub2_set_updated_at();

-- A completed workout is implicitly locked. This array is only for explicit
-- future locks selected by the runner.
alter table public.weekly_plan_preferences
  add column if not exists locked_session_ids text[] not null default '{}'::text[];

alter table public.weekly_plan_preferences
  drop constraint if exists weekly_plan_preferences_lock_count_check;

alter table public.weekly_plan_preferences
  add constraint weekly_plan_preferences_lock_count_check
  check (pg_catalog.cardinality(locked_session_ids) <= 7);

-- Persist how a parsed activity was matched. Automatic links remain visibly
-- different from a runner-confirmed link and can always be unlinked.
alter table public.activity_files
  add column if not exists link_source text,
  add column if not exists match_confidence smallint,
  add column if not exists match_reason text,
  add column if not exists matched_at timestamptz,
  add column if not exists auto_match_dismissed_at timestamptz;

update public.activity_files
set
  link_source = 'manual',
    match_confidence = null,
    match_reason = null,
    matched_at = coalesce(processed_at, updated_at, uploaded_at),
    auto_match_dismissed_at = null
where planned_session_id is not null
  and link_source is null;

alter table public.activity_files
  add constraint activity_files_link_source_check
  check (link_source is null or link_source in ('auto', 'manual'));

alter table public.activity_files
  add constraint activity_files_match_confidence_check
  check (match_confidence is null or match_confidence between 0 and 100);

alter table public.activity_files
  add constraint activity_files_link_provenance_check
  check (
    (
      planned_session_id is null
      and link_source is null
      and match_confidence is null
      and match_reason is null
      and matched_at is null
    )
    or (
      planned_session_id is not null
      and link_source is not null
      and matched_at is not null
      and (
        link_source = 'manual'
        or (
          match_confidence between 90 and 100
          and nullif(pg_catalog.btrim(match_reason), '') is not null
        )
      )
    )
  );

-- Keep the original two-argument RPC compatible with already deployed clients.
create or replace function public.set_activity_file_session(
  p_file_id uuid,
  p_planned_session_id text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_session_date date;
  v_activity_date date;
begin
  if v_user_id is null then
    raise exception 'ACTIVITY_AUTH_REQUIRED' using errcode = '42501';
  end if;

  select (file.summary ->> 'activityDate')::date
  into v_activity_date
  from public.activity_files as file
  where file.id = p_file_id
    and file.user_id = v_user_id
    and file.status = 'ready';

  if not found then
    return false;
  end if;

  if p_planned_session_id is not null then
    if p_planned_session_id !~
      '^[12][0-9]{3}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01]):(rest|easy|quality|hyrox|long|race)$' then
      raise exception 'ACTIVITY_SESSION_ID_INVALID' using errcode = '22023';
    end if;
    v_session_date := pg_catalog.left(p_planned_session_id, 10)::date;
    if pg_catalog.to_char(v_session_date, 'YYYY-MM-DD')
       <> pg_catalog.left(p_planned_session_id, 10) then
      raise exception 'ACTIVITY_SESSION_DATE_INVALID' using errcode = '22023';
    end if;
    if v_activity_date is distinct from v_session_date then
      raise exception 'ACTIVITY_SESSION_DATE_MISMATCH' using errcode = '22023';
    end if;
  end if;

  update public.activity_files as file
  set
    planned_session_id = p_planned_session_id,
    link_source = case when p_planned_session_id is null then null else 'manual' end,
    match_confidence = null,
    match_reason = null,
    matched_at = case when p_planned_session_id is null then null else now() end,
    auto_match_dismissed_at = case
      when p_planned_session_id is null then now()
      else null
    end
  where file.id = p_file_id
    and file.user_id = v_user_id
    and file.status = 'ready';

  return found;
exception
  when datetime_field_overflow or invalid_datetime_format then
    raise exception 'ACTIVITY_SESSION_DATE_INVALID' using errcode = '22023';
end;
$$;

-- New clients call the provenance-aware overload for both automatic and
-- manual matching.
create or replace function public.set_activity_file_session(
  p_file_id uuid,
  p_planned_session_id text,
  p_link_source text,
  p_match_confidence smallint,
  p_match_reason text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_session_date date;
  v_activity_date date;
  v_requested_source text := coalesce(p_link_source, 'manual');
  v_source text := case
    when p_planned_session_id is null then null
    else coalesce(p_link_source, 'manual')
  end;
begin
  if v_user_id is null then
    raise exception 'ACTIVITY_AUTH_REQUIRED' using errcode = '42501';
  end if;

  select (file.summary ->> 'activityDate')::date
  into v_activity_date
  from public.activity_files as file
  where file.id = p_file_id
    and file.user_id = v_user_id
    and file.status = 'ready';

  if not found then
    return false;
  end if;

  if p_planned_session_id is not null then
    if p_planned_session_id !~
      '^[12][0-9]{3}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01]):(rest|easy|quality|hyrox|long|race)$' then
      raise exception 'ACTIVITY_SESSION_ID_INVALID' using errcode = '22023';
    end if;
    if v_source not in ('auto', 'manual') then
      raise exception 'ACTIVITY_LINK_SOURCE_INVALID' using errcode = '22023';
    end if;
    if v_source = 'auto'
       and (
         p_match_confidence is null
         or p_match_confidence < 90
         or nullif(pg_catalog.btrim(p_match_reason), '') is null
       ) then
      raise exception 'ACTIVITY_AUTO_MATCH_EVIDENCE_REQUIRED' using errcode = '22023';
    end if;
    v_session_date := pg_catalog.left(p_planned_session_id, 10)::date;
    if pg_catalog.to_char(v_session_date, 'YYYY-MM-DD')
       <> pg_catalog.left(p_planned_session_id, 10) then
      raise exception 'ACTIVITY_SESSION_DATE_INVALID' using errcode = '22023';
    end if;
    if v_activity_date is distinct from v_session_date then
      raise exception 'ACTIVITY_SESSION_DATE_MISMATCH' using errcode = '22023';
    end if;
  end if;

  update public.activity_files as file
  set
    planned_session_id = p_planned_session_id,
    link_source = v_source,
    match_confidence = case
      when p_planned_session_id is null or v_source = 'manual' then null
      else p_match_confidence
    end,
    match_reason = case
      when p_planned_session_id is null or v_source = 'manual' then null
      else pg_catalog.left(pg_catalog.btrim(p_match_reason), 500)
    end,
    matched_at = case when p_planned_session_id is null then null else now() end,
    auto_match_dismissed_at = case
      when p_planned_session_id is null and v_requested_source = 'manual' then now()
      else null
    end
  where file.id = p_file_id
    and file.user_id = v_user_id
    and file.status = 'ready';

  return found;
exception
  when datetime_field_overflow or invalid_datetime_format then
    raise exception 'ACTIVITY_SESSION_DATE_INVALID' using errcode = '22023';
end;
$$;

revoke all on function public.set_activity_file_session(
  uuid,
  text,
  text,
  smallint,
  text
)
from public, anon, authenticated;

grant execute on function public.set_activity_file_session(
  uuid,
  text,
  text,
  smallint,
  text
)
to authenticated;

grant select, insert, update
on table public.coach_recommendations
to authenticated;

-- Post-session check-ins may only be created for today or an elapsed Bangkok
-- calendar date. Split the legacy all-operations policy so future workouts
-- cannot be marked complete through a direct PostgREST call.
drop policy if exists "workout_checkins_own_rows"
on public.workout_checkins;

create policy "workout_checkins_select_own"
on public.workout_checkins for select
to authenticated
using ((select auth.uid()) = user_id);

create policy "workout_checkins_insert_elapsed"
on public.workout_checkins for insert
to authenticated
with check (
  (select auth.uid()) = user_id
  and planned_for <= (pg_catalog.statement_timestamp() at time zone 'Asia/Bangkok')::date
);

create policy "workout_checkins_update_elapsed"
on public.workout_checkins for update
to authenticated
using ((select auth.uid()) = user_id)
with check (
  (select auth.uid()) = user_id
  and planned_for <= (pg_catalog.statement_timestamp() at time zone 'Asia/Bangkok')::date
);

create policy "workout_checkins_delete_own"
on public.workout_checkins for delete
to authenticated
using ((select auth.uid()) = user_id);
