create table if not exists public.readiness_imports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  captured_on date not null default current_date,
  storage_path text not null unique,
  original_name text not null,
  size_bytes bigint not null check (size_bytes between 1 and 8388608),
  mime_type text not null check (
    mime_type in ('image/jpeg', 'image/png', 'image/webp')
  ),
  status text not null default 'uploaded' check (
    status in ('uploaded', 'parsing', 'needs_review', 'confirmed', 'failed')
  ),
  parsed_payload jsonb,
  parse_confidence numeric(4, 3) check (
    parse_confidence between 0 and 1
  ),
  parser_model text,
  parse_error text,
  parse_attempt_count smallint not null default 0 check (
    parse_attempt_count between 0 and 3
  ),
  parse_lease_token uuid,
  parse_lease_expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  parsed_at timestamptz,
  confirmed_at timestamptz
);

alter table public.readiness_imports
  add constraint readiness_imports_id_user_unique unique (id, user_id);

create table if not exists public.readiness_parse_events (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  import_id uuid not null,
  attempted_at timestamptz not null default now(),
  constraint readiness_parse_events_import_owner_fk
    foreign key (import_id, user_id)
    references public.readiness_imports(id, user_id)
    on delete cascade
);

create index if not exists readiness_imports_user_captured_idx
  on public.readiness_imports (user_id, captured_on desc, created_at desc);

create index if not exists readiness_parse_events_user_time_idx
  on public.readiness_parse_events (user_id, attempted_at desc);

create index if not exists readiness_parse_events_import_idx
  on public.readiness_parse_events (import_id, user_id);

create table if not exists public.daily_readiness (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  readiness_date date not null,
  readiness_score smallint check (readiness_score between 1 and 100),
  readiness_label text check (
    readiness_label in ('poor', 'low', 'moderate', 'high', 'prime', 'unknown')
  ),
  sleep_score smallint check (sleep_score between 0 and 100),
  recovery_hours numeric(5, 2) check (recovery_hours between 0 and 240),
  hrv_status text,
  acute_load_status text,
  sleep_history_status text,
  stress_history_status text,
  energy smallint check (energy between 1 and 5),
  leg_soreness smallint check (leg_soreness between 0 and 5),
  pain boolean not null default false,
  illness boolean not null default false,
  work_stress smallint check (work_stress between 1 and 5),
  notes text,
  source_import_id uuid,
  source text not null default 'garmin_screenshot' check (
    source in ('garmin_screenshot', 'manual')
  ),
  confirmed_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, readiness_date),
  constraint daily_readiness_import_owner_fk
    foreign key (source_import_id, user_id)
    references public.readiness_imports(id, user_id)
    on delete set null (source_import_id)
);

create index if not exists daily_readiness_user_date_idx
  on public.daily_readiness (user_id, readiness_date desc);

create index if not exists daily_readiness_source_import_idx
  on public.daily_readiness (source_import_id, user_id)
  where source_import_id is not null;

drop trigger if exists readiness_imports_set_updated_at on public.readiness_imports;
create trigger readiness_imports_set_updated_at
before update on public.readiness_imports
for each row execute function public.sub2_set_updated_at();

drop trigger if exists daily_readiness_set_updated_at on public.daily_readiness;
create trigger daily_readiness_set_updated_at
before update on public.daily_readiness
for each row execute function public.sub2_set_updated_at();

create or replace function public.claim_readiness_import(
  p_import_id uuid,
  p_parser_model text
)
returns table (
  id uuid,
  storage_path text,
  mime_type text,
  size_bytes bigint,
  lease_token uuid,
  attempt_number smallint
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_import public.readiness_imports%rowtype;
  v_import_attempts integer;
  v_recent_attempts integer;
  v_lease_token uuid;
  v_now timestamptz := statement_timestamp();
begin
  if v_user_id is null then
    raise exception 'READINESS_AUTH_REQUIRED' using errcode = '42501';
  end if;

  -- Serialize claims per user so concurrent imports cannot race past the 24-hour cap.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_user_id::text, 726334981)
  );

  select ri.*
  into v_import
  from public.readiness_imports as ri
  where ri.id = p_import_id
    and ri.user_id = v_user_id
  for update;

  if not found then
    raise exception 'READINESS_IMPORT_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_import.status = 'confirmed' then
    raise exception 'READINESS_IMPORT_CONFIRMED' using errcode = 'P0001';
  end if;

  if v_import.status = 'parsing'
     and v_import.parse_lease_expires_at is not null
     and v_import.parse_lease_expires_at > v_now then
    raise exception 'READINESS_IMPORT_BUSY' using errcode = 'P0001';
  end if;

  if v_import.status not in ('uploaded', 'failed', 'needs_review', 'parsing') then
    raise exception 'READINESS_IMPORT_INVALID_STATE' using errcode = 'P0001';
  end if;

  select pg_catalog.count(*)::integer
  into v_import_attempts
  from public.readiness_parse_events as attempt
  where attempt.import_id = p_import_id
    and attempt.user_id = v_user_id;

  v_import_attempts := greatest(
    v_import_attempts,
    v_import.parse_attempt_count::integer
  );

  if v_import_attempts >= 3 then
    raise exception 'READINESS_IMPORT_ATTEMPT_LIMIT' using errcode = 'P0001';
  end if;

  select pg_catalog.count(*)::integer
  into v_recent_attempts
  from public.readiness_parse_events as attempt
  where attempt.user_id = v_user_id
    and attempt.attempted_at >= v_now - interval '24 hours';

  if v_recent_attempts >= 12 then
    raise exception 'READINESS_DAILY_ATTEMPT_LIMIT' using errcode = 'P0001';
  end if;

  v_lease_token := gen_random_uuid();

  update public.readiness_imports as ri
  set
    status = 'parsing',
    parsed_payload = null,
    parse_confidence = null,
    parser_model = pg_catalog.left(nullif(pg_catalog.btrim(p_parser_model), ''), 200),
    parse_error = null,
    parsed_at = null,
    parse_attempt_count = (v_import_attempts + 1)::smallint,
    parse_lease_token = v_lease_token,
    parse_lease_expires_at = v_now + interval '2 minutes'
  where ri.id = p_import_id
    and ri.user_id = v_user_id;

  insert into public.readiness_parse_events (user_id, import_id, attempted_at)
  values (v_user_id, p_import_id, v_now);

  return query
  select
    v_import.id,
    v_import.storage_path,
    v_import.mime_type,
    v_import.size_bytes,
    v_lease_token,
    (v_import_attempts + 1)::smallint;
end;
$$;

create or replace function public.finish_readiness_import(
  p_import_id uuid,
  p_lease_token uuid,
  p_succeeded boolean,
  p_parsed_payload jsonb default null,
  p_parse_confidence numeric default null,
  p_parse_error text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception 'READINESS_AUTH_REQUIRED' using errcode = '42501';
  end if;

  if p_succeeded and p_parsed_payload is null then
    raise exception 'READINESS_RESULT_REQUIRED' using errcode = '22023';
  end if;

  if p_succeeded
     and pg_catalog.octet_length(p_parsed_payload::text) > 16384 then
    raise exception 'READINESS_RESULT_TOO_LARGE' using errcode = '22023';
  end if;

  if p_parse_confidence is not null
     and (p_parse_confidence < 0 or p_parse_confidence > 1) then
    raise exception 'READINESS_CONFIDENCE_INVALID' using errcode = '22023';
  end if;

  update public.readiness_imports as ri
  set
    status = case when p_succeeded then 'needs_review' else 'failed' end,
    parsed_payload = case when p_succeeded then p_parsed_payload else null end,
    parse_confidence = case when p_succeeded then p_parse_confidence else null end,
    parse_error = case
      when p_succeeded then null
      else pg_catalog.left(coalesce(p_parse_error, 'Unknown parsing error'), 500)
    end,
    parsed_at = case when p_succeeded then statement_timestamp() else null end,
    parse_lease_token = null,
    parse_lease_expires_at = null
  where ri.id = p_import_id
    and ri.user_id = v_user_id
    and ri.status = 'parsing'
    and ri.parse_lease_token = p_lease_token;

  return found;
end;
$$;

create or replace function public.confirm_readiness_import(p_import_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception 'READINESS_AUTH_REQUIRED' using errcode = '42501';
  end if;

  -- Manual confirmation is intentionally valid from every state, including an
  -- active/stale parsing lease, so an AI or network failure never blocks saving.
  update public.readiness_imports as ri
  set
    status = 'confirmed',
    confirmed_at = statement_timestamp(),
    parse_lease_token = null,
    parse_lease_expires_at = null
  where ri.id = p_import_id
    and ri.user_id = v_user_id;

  return found;
end;
$$;

alter table public.readiness_imports enable row level security;
alter table public.readiness_parse_events enable row level security;
alter table public.daily_readiness enable row level security;

create policy "readiness_imports_select_own"
on public.readiness_imports for select
to authenticated
using ((select auth.uid()) = user_id);

create policy "readiness_imports_insert_own"
on public.readiness_imports for insert
to authenticated
with check (
  (select auth.uid()) = user_id
  and pg_catalog.split_part(storage_path, '/', 1) = (select auth.uid())::text
  and status = 'uploaded'
  and parsed_payload is null
  and parse_confidence is null
  and parser_model is null
  and parse_error is null
  and parse_attempt_count = 0
  and parse_lease_token is null
  and parse_lease_expires_at is null
  and parsed_at is null
  and confirmed_at is null
);

create policy "daily_readiness_own_rows"
on public.daily_readiness for all
to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

revoke all on table public.readiness_imports from anon, authenticated;
grant select, insert on table public.readiness_imports to authenticated;

revoke all on table public.readiness_parse_events from anon, authenticated;

revoke all on function public.claim_readiness_import(uuid, text) from public, anon;
revoke all on function public.finish_readiness_import(uuid, uuid, boolean, jsonb, numeric, text) from public, anon;
revoke all on function public.confirm_readiness_import(uuid) from public, anon;

grant execute on function public.claim_readiness_import(uuid, text) to authenticated;
grant execute on function public.finish_readiness_import(uuid, uuid, boolean, jsonb, numeric, text) to authenticated;
grant execute on function public.confirm_readiness_import(uuid) to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'readiness-screenshots',
  'readiness-screenshots',
  false,
  8388608,
  array[
    'image/jpeg',
    'image/png',
    'image/webp'
  ]
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy "readiness_storage_select_own"
on storage.objects for select
to authenticated
using (
  bucket_id = 'readiness-screenshots'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

create policy "readiness_storage_insert_own"
on storage.objects for insert
to authenticated
with check (
  bucket_id = 'readiness-screenshots'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

create policy "readiness_storage_update_own"
on storage.objects for update
to authenticated
using (
  bucket_id = 'readiness-screenshots'
  and (storage.foldername(name))[1] = (select auth.uid())::text
)
with check (
  bucket_id = 'readiness-screenshots'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

create policy "readiness_storage_delete_own"
on storage.objects for delete
to authenticated
using (
  bucket_id = 'readiness-screenshots'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);
