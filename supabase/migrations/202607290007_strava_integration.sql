-- Strava is an optional server-managed activity source. OAuth credentials,
-- callback state, and webhook envelopes are deliberately service-only. A
-- runner can read only their normalized activities and a safe connection
-- projection; token ciphertext never crosses the browser boundary.

create table public.strava_connections (
  user_id uuid primary key references auth.users(id) on delete cascade,
  strava_athlete_id bigint not null unique
    check (strava_athlete_id > 0),
  status text not null default 'connected'
    check (status in ('connected', 'error', 'revoked')),
  access_token_ciphertext text,
  refresh_token_ciphertext text,
  token_key_version smallint not null default 1
    check (token_key_version between 1 and 32767),
  token_expires_at timestamptz,
  granted_scopes text[] not null default '{}'::text[],
  athlete_json jsonb not null default '{}'::jsonb
    check (
      pg_catalog.jsonb_typeof(athlete_json) = 'object'
      and pg_catalog.pg_column_size(athlete_json) <= 65536
    ),
  automatic_sync boolean not null default true,
  connected_at timestamptz not null default now(),
  last_synced_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint strava_connections_scopes_check check (
    pg_catalog.cardinality(granted_scopes) <= 20
    and pg_catalog.array_position(granted_scopes, null) is null
    and pg_catalog.length(pg_catalog.array_to_string(granted_scopes, ',')) <= 1000
  ),
  constraint strava_connections_token_state_check check (
    (
      status in ('connected', 'error')
      and nullif(pg_catalog.btrim(access_token_ciphertext), '') is not null
      and nullif(pg_catalog.btrim(refresh_token_ciphertext), '') is not null
      and pg_catalog.length(access_token_ciphertext) <= 8192
      and pg_catalog.length(refresh_token_ciphertext) <= 8192
      and token_expires_at is not null
      and revoked_at is null
    )
    or (
      status = 'revoked'
      and access_token_ciphertext is null
      and refresh_token_ciphertext is null
      and token_expires_at is null
      and revoked_at is not null
    )
  ),
  constraint strava_connections_timestamps_check check (
    updated_at >= created_at
    and (revoked_at is null or revoked_at >= connected_at)
  )
);

create table public.strava_oauth_states (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  state_hash text not null unique
    check (state_hash ~ '^[0-9a-f]{64}$'),
  redirect_uri text not null
    check (
      pg_catalog.length(redirect_uri) between 1 and 2000
      and redirect_uri ~ '^https?://'
    ),
  return_path text not null default '/'
    check (
      pg_catalog.length(return_path) between 1 and 500
      and pg_catalog.left(return_path, 1) = '/'
      and pg_catalog.left(return_path, 2) <> '//'
      and pg_catalog.strpos(return_path, E'\\') = 0
    ),
  code_verifier_ciphertext text
    check (
      code_verifier_ciphertext is null
      or pg_catalog.length(code_verifier_ciphertext) between 16 and 8192
    ),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now(),
  constraint strava_oauth_states_lifecycle_check check (
    expires_at > created_at
    and (consumed_at is null or consumed_at >= created_at)
  )
);

create table public.strava_activities (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  strava_activity_id bigint not null unique
    check (strava_activity_id > 0),
  strava_athlete_id bigint not null
    check (strava_athlete_id > 0),
  name text
    check (name is null or pg_catalog.length(name) between 1 and 500),
  sport_type text
    check (sport_type is null or pg_catalog.length(sport_type) between 1 and 100),
  start_date timestamptz not null,
  start_date_local timestamp without time zone,
  timezone text
    check (timezone is null or pg_catalog.length(timezone) between 1 and 100),
  activity_date date not null,
  moving_time_seconds integer
    check (moving_time_seconds is null or moving_time_seconds between 0 and 604800),
  elapsed_time_seconds integer
    check (elapsed_time_seconds is null or elapsed_time_seconds between 0 and 1209600),
  distance_meters numeric(12, 3)
    check (distance_meters is null or distance_meters between 0 and 5000000),
  total_elevation_gain_meters numeric(10, 2)
    check (
      total_elevation_gain_meters is null
      or total_elevation_gain_meters between 0 and 500000
    ),
  average_heart_rate numeric(6, 2)
    check (average_heart_rate is null or average_heart_rate between 20 and 260),
  maximum_heart_rate numeric(6, 2)
    check (maximum_heart_rate is null or maximum_heart_rate between 20 and 260),
  average_watts numeric(8, 2)
    check (average_watts is null or average_watts between 0 and 5000),
  maximum_watts numeric(8, 2)
    check (maximum_watts is null or maximum_watts between 0 and 10000),
  kilojoules numeric(12, 2)
    check (kilojoules is null or kilojoules between 0 and 1000000),
  trainer boolean not null default false,
  commute boolean not null default false,
  manual boolean not null default false,
  private boolean not null default false,
  summary jsonb not null default '{}'::jsonb
    check (
      pg_catalog.jsonb_typeof(summary) = 'object'
      and pg_catalog.pg_column_size(summary) <= 4194304
    ),
  source_payload jsonb not null default '{}'::jsonb
    check (
      pg_catalog.jsonb_typeof(source_payload) = 'object'
      and pg_catalog.pg_column_size(source_payload) <= 16777216
    ),
  source_updated_at timestamptz,
  last_synced_at timestamptz not null default now(),
  deleted_at timestamptz,
  planned_session_id text
    check (
      planned_session_id is null
      or planned_session_id ~
        '^[12][0-9]{3}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01]):(rest|easy|quality|hyrox|long|race)$'
    ),
  link_source text
    check (link_source is null or link_source in ('auto', 'manual')),
  match_confidence smallint
    check (match_confidence is null or match_confidence between 0 and 100),
  match_reason text
    check (match_reason is null or pg_catalog.length(match_reason) between 1 and 500),
  linked_at timestamptz,
  auto_match_dismissed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint strava_activities_duration_check check (
    moving_time_seconds is null
    or elapsed_time_seconds is null
    or moving_time_seconds <= elapsed_time_seconds
  ),
  constraint strava_activities_heart_rate_check check (
    average_heart_rate is null
    or maximum_heart_rate is null
    or average_heart_rate <= maximum_heart_rate
  ),
  constraint strava_activities_power_check check (
    average_watts is null
    or maximum_watts is null
    or average_watts <= maximum_watts
  ),
  constraint strava_activities_link_provenance_check check (
    (
      planned_session_id is null
      and link_source is null
      and match_confidence is null
      and match_reason is null
      and linked_at is null
    )
    or (
      planned_session_id is not null
      and link_source is not null
      and linked_at is not null
      and (
        link_source = 'manual'
        or (
          match_confidence is not null
          and match_confidence between 90 and 100
          and nullif(pg_catalog.btrim(match_reason), '') is not null
        )
      )
    )
  ),
  constraint strava_activities_timestamps_check check (
    updated_at >= created_at
    and (source_updated_at is null or source_updated_at <= last_synced_at)
    and (deleted_at is null or deleted_at >= start_date)
    and (linked_at is null or linked_at >= start_date)
  )
);

create table public.strava_webhook_events (
  id bigint generated always as identity primary key,
  subscription_id bigint not null
    check (subscription_id > 0),
  object_type text not null
    check (object_type in ('activity', 'athlete')),
  object_id bigint not null
    check (object_id > 0),
  aspect_type text not null
    check (aspect_type in ('create', 'update', 'delete')),
  strava_athlete_id bigint not null
    check (strava_athlete_id > 0),
  event_time bigint not null
    check (event_time > 0),
  user_id uuid references auth.users(id) on delete set null,
  payload jsonb not null default '{}'::jsonb
    check (
      pg_catalog.jsonb_typeof(payload) = 'object'
      and pg_catalog.pg_column_size(payload) <= 262144
    ),
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'processed', 'failed', 'ignored')),
  attempt_count smallint not null default 0
    check (attempt_count between 0 and 10),
  processing_lease_token uuid,
  processing_lease_expires_at timestamptz,
  processed_at timestamptz,
  last_error text
    check (last_error is null or pg_catalog.length(last_error) between 1 and 2000),
  received_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint strava_webhook_events_provider_event_unique
    unique (
      subscription_id,
      object_type,
      object_id,
      aspect_type,
      event_time
    ),
  constraint strava_webhook_events_lifecycle_check check (
    (
      status = 'processing'
      and processing_lease_token is not null
      and processing_lease_expires_at is not null
      and processing_lease_expires_at > received_at
      and processed_at is null
    )
    or (
      status in ('processed', 'ignored')
      and processing_lease_token is null
      and processing_lease_expires_at is null
      and processed_at is not null
    )
    or (
      status in ('pending', 'failed')
      and processing_lease_token is null
      and processing_lease_expires_at is null
      and processed_at is null
    )
  ),
  constraint strava_webhook_events_timestamps_check check (
    updated_at >= received_at
    and (processed_at is null or processed_at >= received_at)
  )
);

create index strava_connections_status_idx
  on public.strava_connections (status, updated_at desc);

create index strava_oauth_states_user_created_idx
  on public.strava_oauth_states (user_id, created_at desc);

create index strava_oauth_states_unconsumed_expiry_idx
  on public.strava_oauth_states (expires_at)
  where consumed_at is null;

create index strava_activities_user_date_idx
  on public.strava_activities (
    user_id,
    activity_date desc,
    start_date desc,
    id desc
  )
  where deleted_at is null;

create index strava_activities_athlete_start_idx
  on public.strava_activities (
    strava_athlete_id,
    start_date desc
  );

create index strava_activities_user_planned_session_idx
  on public.strava_activities (
    user_id,
    planned_session_id,
    start_date desc
  )
  where planned_session_id is not null
    and deleted_at is null;

create index strava_webhook_events_work_queue_idx
  on public.strava_webhook_events (status, received_at, id)
  where status in ('pending', 'failed');

create index strava_webhook_events_athlete_object_idx
  on public.strava_webhook_events (
    strava_athlete_id,
    object_type,
    object_id,
    received_at desc
  );

drop trigger if exists strava_connections_set_updated_at
on public.strava_connections;

create trigger strava_connections_set_updated_at
before update on public.strava_connections
for each row execute function public.sub2_set_updated_at();

drop trigger if exists strava_activities_set_updated_at
on public.strava_activities;

create trigger strava_activities_set_updated_at
before update on public.strava_activities
for each row execute function public.sub2_set_updated_at();

drop trigger if exists strava_webhook_events_set_updated_at
on public.strava_webhook_events;

create trigger strava_webhook_events_set_updated_at
before update on public.strava_webhook_events
for each row execute function public.sub2_set_updated_at();

alter table public.strava_connections enable row level security;
alter table public.strava_oauth_states enable row level security;
alter table public.strava_activities enable row level security;
alter table public.strava_webhook_events enable row level security;

create policy "strava_activities_select_own"
on public.strava_activities for select
to authenticated
using ((select auth.uid()) = user_id);

revoke all on table public.strava_connections
from public, anon, authenticated, service_role;

revoke all on table public.strava_oauth_states
from public, anon, authenticated, service_role;

revoke all on table public.strava_activities
from public, anon, authenticated, service_role;

revoke all on table public.strava_webhook_events
from public, anon, authenticated, service_role;

grant select, insert, update, delete
on table public.strava_connections
to service_role;

grant select, insert, update, delete
on table public.strava_oauth_states
to service_role;

grant select, insert, update, delete
on table public.strava_activities
to service_role;

grant select, insert, update, delete
on table public.strava_webhook_events
to service_role;

grant select
on table public.strava_activities
to authenticated;

revoke all on sequence public.strava_webhook_events_id_seq
from public, anon, authenticated, service_role;

grant usage, select
on sequence public.strava_webhook_events_id_seq
to service_role;

create or replace function public.get_strava_connection_status()
returns table (
  connected boolean,
  status text,
  strava_athlete_id bigint,
  athlete_name text,
  profile_image_url text,
  granted_scopes text[],
  token_expires_at timestamptz,
  last_synced_at timestamptz,
  connected_at timestamptz,
  automatic_sync boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception 'STRAVA_AUTH_REQUIRED' using errcode = '42501';
  end if;

  return query
  select
    connection.status <> 'revoked',
    connection.status,
    connection.strava_athlete_id,
    coalesce(
      nullif(
        pg_catalog.btrim(
          pg_catalog.concat_ws(
            ' ',
            nullif(
              pg_catalog.btrim(connection.athlete_json ->> 'firstname'),
              ''
            ),
            nullif(
              pg_catalog.btrim(connection.athlete_json ->> 'lastname'),
              ''
            )
          )
        ),
        ''
      ),
      nullif(pg_catalog.btrim(connection.athlete_json ->> 'username'), ''),
      'Strava athlete'
    ),
    coalesce(
      nullif(pg_catalog.btrim(connection.athlete_json ->> 'profile'), ''),
      nullif(pg_catalog.btrim(connection.athlete_json ->> 'profile_medium'), '')
    ),
    connection.granted_scopes,
    connection.token_expires_at,
    connection.last_synced_at,
    connection.connected_at,
    connection.automatic_sync
  from public.strava_connections as connection
  where connection.user_id = v_user_id;

  if not found then
    return query
    select
      false,
      'disconnected'::text,
      null::bigint,
      null::text,
      null::text,
      '{}'::text[],
      null::timestamptz,
      null::timestamptz,
      null::timestamptz,
      false;
  end if;
end;
$$;

create or replace function public.set_strava_activity_session(
  p_activity_id uuid,
  p_planned_session_id text,
  p_link_source text default 'manual',
  p_match_confidence smallint default null,
  p_match_reason text default null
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
    raise exception 'STRAVA_AUTH_REQUIRED' using errcode = '42501';
  end if;

  select activity.activity_date
  into v_activity_date
  from public.strava_activities as activity
  where activity.id = p_activity_id
    and activity.user_id = v_user_id
    and activity.deleted_at is null
  for update;

  if not found then
    return false;
  end if;

  if v_requested_source not in ('auto', 'manual') then
    raise exception 'STRAVA_LINK_SOURCE_INVALID' using errcode = '22023';
  end if;

  if p_planned_session_id is not null then
    if p_planned_session_id !~
      '^[12][0-9]{3}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01]):(rest|easy|quality|hyrox|long|race)$' then
      raise exception 'STRAVA_SESSION_ID_INVALID' using errcode = '22023';
    end if;

    if v_source = 'auto'
       and (
         p_match_confidence is null
         or p_match_confidence < 90
         or nullif(pg_catalog.btrim(p_match_reason), '') is null
       ) then
      raise exception 'STRAVA_AUTO_MATCH_EVIDENCE_REQUIRED'
        using errcode = '22023';
    end if;

    v_session_date := pg_catalog.left(p_planned_session_id, 10)::date;

    if pg_catalog.to_char(v_session_date, 'YYYY-MM-DD')
       <> pg_catalog.left(p_planned_session_id, 10) then
      raise exception 'STRAVA_SESSION_DATE_INVALID' using errcode = '22023';
    end if;

    if v_activity_date is distinct from v_session_date then
      raise exception 'STRAVA_SESSION_DATE_MISMATCH' using errcode = '22023';
    end if;
  end if;

  update public.strava_activities as activity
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
    linked_at = case
      when p_planned_session_id is null then null
      else now()
    end,
    auto_match_dismissed_at = case
      when p_planned_session_id is null
       and v_requested_source = 'manual' then now()
      else null
    end
  where activity.id = p_activity_id
    and activity.user_id = v_user_id
    and activity.deleted_at is null;

  return found;
exception
  when datetime_field_overflow or invalid_datetime_format then
    raise exception 'STRAVA_SESSION_DATE_INVALID' using errcode = '22023';
end;
$$;

revoke all on function public.get_strava_connection_status()
from public, anon, authenticated, service_role;

revoke all on function public.set_strava_activity_session(
  uuid,
  text,
  text,
  smallint,
  text
)
from public, anon, authenticated, service_role;

grant execute on function public.get_strava_connection_status()
to authenticated;

grant execute on function public.set_strava_activity_session(
  uuid,
  text,
  text,
  smallint,
  text
)
to authenticated;
