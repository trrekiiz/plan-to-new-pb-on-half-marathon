-- Distinguish a completed 90-day history import from an incremental sync.
-- Existing connections intentionally start with NULL so deployments that
-- previously stopped after 20 activities recover the missing history.

alter table public.strava_connections
add column history_backfilled_at timestamptz;

alter table public.strava_connections
add constraint strava_connections_history_backfill_timestamp_check
check (
  history_backfilled_at is null
  or history_backfilled_at >= connected_at
);

drop function if exists public.get_strava_connection_status();

create function public.get_strava_connection_status()
returns table (
  connected boolean,
  status text,
  strava_athlete_id bigint,
  athlete_name text,
  profile_image_url text,
  granted_scopes text[],
  token_expires_at timestamptz,
  last_synced_at timestamptz,
  history_backfilled_at timestamptz,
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
    connection.history_backfilled_at,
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
      null::timestamptz,
      false;
  end if;
end;
$$;

revoke all on function public.get_strava_connection_status()
from public, anon, authenticated, service_role;

grant execute on function public.get_strava_connection_status()
to authenticated;
