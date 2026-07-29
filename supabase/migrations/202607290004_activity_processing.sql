-- Activity files start as owner-created upload receipts. Analyzer-owned fields
-- are written only through the lease RPCs below so clients cannot make a file
-- look parsed by directly updating its summary or status.
alter table public.activity_files
  add column if not exists planned_session_id text,
  add column if not exists content_sha256 text,
  add column if not exists duplicate_of_file_id uuid,
  add column if not exists analysis_version text,
  add column if not exists analysis_revision integer,
  add column if not exists processing_attempt_count smallint not null default 0,
  add column if not exists processing_lease_token uuid,
  add column if not exists processing_lease_expires_at timestamptz,
  add column if not exists processing_started_at timestamptz,
  add column if not exists updated_at timestamptz not null default now();

-- No analyzer existed before this migration, so an old "processing" row cannot
-- own a valid lease. Reset it (and malformed terminal rows) to uploaded so all
-- existing files can be claimed by the new processor.
update public.activity_files
set
  status = 'uploaded',
  parse_error = null,
  summary = null,
  processed_at = null,
  content_sha256 = null,
  duplicate_of_file_id = null,
  analysis_version = null,
  analysis_revision = null,
  processing_lease_token = null,
  processing_lease_expires_at = null,
  processing_started_at = null
where status = 'processing'
   or (
     status = 'ready'
     and (
       summary is null
       or jsonb_typeof(summary) <> 'object'
       or coalesce(summary ->> 'schemaVersion', '') <> '1'
       or coalesce(jsonb_typeof(summary -> 'thresholds'), '') <> 'object'
     )
   );

update public.activity_files
set
  summary = null,
  parse_error = null,
  processed_at = null,
  content_sha256 = null,
  duplicate_of_file_id = null,
  analysis_version = null,
  analysis_revision = null,
  processing_lease_token = null,
  processing_lease_expires_at = null,
  processing_started_at = null
where status = 'uploaded';

update public.activity_files
set
  summary = null,
  parse_error = coalesce(nullif(parse_error, ''), 'Legacy processing failure'),
  processed_at = coalesce(processed_at, uploaded_at),
  content_sha256 = null,
  duplicate_of_file_id = null,
  analysis_version = null,
  analysis_revision = null,
  processing_lease_token = null,
  processing_lease_expires_at = null
where status = 'failed';

update public.activity_files
set
  parse_error = null,
  processed_at = coalesce(processed_at, uploaded_at),
  analysis_version = coalesce(
    nullif(left(btrim(summary ->> 'analyzerVersion'), 100), ''),
    'legacy'
  ),
  analysis_revision = 1,
  content_sha256 = case
    when lower(
      coalesce(
        summary ->> 'sourceSha256',
        summary ->> 'sha256',
        ''
      )
    ) ~ '^[0-9a-f]{64}$'
      then lower(coalesce(summary ->> 'sourceSha256', summary ->> 'sha256'))
    else null
  end,
  processing_lease_token = null,
  processing_lease_expires_at = null
where status = 'ready';

alter table public.activity_files
  add constraint activity_files_id_user_unique unique (id, user_id);

alter table public.activity_files
  add constraint activity_files_planned_session_id_check
  check (
    planned_session_id is null
    or planned_session_id ~
      '^[12][0-9]{3}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01]):(rest|easy|quality|hyrox|long|race)$'
  );

alter table public.activity_files
  add constraint activity_files_content_sha256_check
  check (
    content_sha256 is null
    or content_sha256 ~ '^[0-9a-f]{64}$'
  );

alter table public.activity_files
  add constraint activity_files_processing_attempt_count_check
  check (processing_attempt_count between 0 and 5);

alter table public.activity_files
  add constraint activity_files_analysis_revision_check
  check (analysis_revision is null or analysis_revision > 0);

alter table public.activity_files
  add constraint activity_files_duplicate_not_self_check
  check (duplicate_of_file_id is null or duplicate_of_file_id <> id);

alter table public.activity_files
  add constraint activity_files_duplicate_owner_fk
  foreign key (duplicate_of_file_id, user_id)
  references public.activity_files(id, user_id)
  on delete set null (duplicate_of_file_id);

-- Enforce the four-state lifecycle at the database boundary:
-- uploaded -> processing -> ready | failed. An expired processing lease may be
-- reclaimed through claim_activity_file; direct state changes are not granted.
alter table public.activity_files
  add constraint activity_files_processing_state_check
  check (
    (
      status = 'uploaded'
      and summary is null
      and parse_error is null
      and processed_at is null
      and content_sha256 is null
      and duplicate_of_file_id is null
      and analysis_version is null
      and analysis_revision is null
      and processing_lease_token is null
      and processing_lease_expires_at is null
      and processing_started_at is null
    )
    or (
      status = 'processing'
      and summary is null
      and parse_error is null
      and processed_at is null
      and content_sha256 is null
      and duplicate_of_file_id is null
      and analysis_version is null
      and analysis_revision is null
      and processing_lease_token is not null
      and processing_lease_expires_at is not null
      and processing_started_at is not null
      and processing_lease_expires_at > processing_started_at
    )
    or (
      status = 'ready'
      and summary is not null
      and parse_error is null
      and processed_at is not null
      and analysis_version is not null
      and analysis_revision is not null
      and coalesce(summary ->> 'schemaVersion', '') = '1'
      and coalesce(jsonb_typeof(summary -> 'thresholds'), '') = 'object'
      and processing_lease_token is null
      and processing_lease_expires_at is null
    )
    or (
      status = 'failed'
      and summary is null
      and parse_error is not null
      and processed_at is not null
      and content_sha256 is null
      and duplicate_of_file_id is null
      and analysis_version is null
      and analysis_revision is null
      and processing_lease_token is null
      and processing_lease_expires_at is null
    )
  );

create index if not exists activity_files_user_status_uploaded_idx
  on public.activity_files (user_id, status, uploaded_at desc);

create index if not exists activity_files_user_planned_session_idx
  on public.activity_files (user_id, planned_session_id, uploaded_at desc)
  where planned_session_id is not null;

create index if not exists activity_files_user_content_sha256_idx
  on public.activity_files (user_id, content_sha256)
  where content_sha256 is not null;

-- Mark legacy ready rows with the same known content hash. There is purposely
-- no uniqueness constraint on the hash or planned session: every upload keeps
-- its own identity, while duplicate_of_file_id lets consumers avoid double
-- counting and multiple activities can safely link to one planned session.
with ranked_files as (
  select
    file.id,
    first_value(file.id) over (
      partition by file.user_id, file.content_sha256
      order by file.uploaded_at, file.id
    ) as canonical_id
  from public.activity_files as file
  where file.status = 'ready'
    and file.content_sha256 is not null
)
update public.activity_files as file
set duplicate_of_file_id = ranked.canonical_id
from ranked_files as ranked
where file.id = ranked.id
  and file.id <> ranked.canonical_id;

drop trigger if exists activity_files_set_updated_at
on public.activity_files;

create trigger activity_files_set_updated_at
before update on public.activity_files
for each row execute function public.sub2_set_updated_at();

-- This is the immutable analyzer record. activity_files.summary remains a
-- read-compatible projection for the existing application, but authenticated
-- users receive SELECT only on both analyzer-owned representations.
create table if not exists public.activity_analyses (
  id bigint generated always as identity primary key,
  activity_file_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  analysis_revision integer not null check (analysis_revision > 0),
  analyzer_version text not null,
  analysis_schema_version smallint not null default 1
    check (analysis_schema_version between 1 and 32767),
  threshold_snapshot jsonb not null check (
    jsonb_typeof(threshold_snapshot) = 'object'
  ),
  source_sha256 text check (
    source_sha256 is null
    or source_sha256 ~ '^[0-9a-f]{64}$'
  ),
  result jsonb not null check (jsonb_typeof(result) = 'object'),
  analyzed_at timestamptz not null default now(),
  constraint activity_analyses_file_owner_fk
    foreign key (activity_file_id, user_id)
    references public.activity_files(id, user_id)
    on delete cascade,
  constraint activity_analyses_file_revision_unique
    unique (activity_file_id, analysis_revision)
);

insert into public.activity_analyses (
  activity_file_id,
  user_id,
  analysis_revision,
  analyzer_version,
  threshold_snapshot,
  source_sha256,
  result,
  analyzed_at
)
select
  file.id,
  file.user_id,
  file.analysis_revision,
  file.analysis_version,
  file.summary -> 'thresholds',
  file.content_sha256,
  file.summary,
  file.processed_at
from public.activity_files as file
where file.status = 'ready'
  and jsonb_typeof(file.summary) = 'object'
on conflict (activity_file_id, analysis_revision) do nothing;

create index if not exists activity_analyses_user_time_idx
  on public.activity_analyses (user_id, analyzed_at desc);

create index if not exists activity_analyses_file_revision_idx
  on public.activity_analyses (activity_file_id, analysis_revision desc);

-- State transitions are also append-only and not writable through PostgREST.
create table if not exists public.activity_processing_events (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  activity_file_id uuid not null,
  event_type text not null check (
    event_type in ('claimed', 'ready', 'failed')
  ),
  attempt_number smallint not null check (attempt_number between 1 and 5),
  detail jsonb not null default '{}'::jsonb check (
    jsonb_typeof(detail) = 'object'
  ),
  occurred_at timestamptz not null default now(),
  constraint activity_processing_events_file_owner_fk
    foreign key (activity_file_id, user_id)
    references public.activity_files(id, user_id)
    on delete cascade
);

create index if not exists activity_processing_events_file_time_idx
  on public.activity_processing_events (
    activity_file_id,
    user_id,
    occurred_at desc
  );

create index if not exists activity_processing_events_user_time_idx
  on public.activity_processing_events (user_id, occurred_at desc);

create or replace function public.claim_activity_file(p_file_id uuid)
returns table (
  id uuid,
  storage_path text,
  file_type text,
  size_bytes bigint,
  lease_token uuid
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_file public.activity_files%rowtype;
  v_lease_token uuid;
  v_now timestamptz := statement_timestamp();
  v_attempt_number smallint;
  v_expected_thresholds jsonb;
begin
  if v_user_id is null then
    raise exception 'ACTIVITY_AUTH_REQUIRED' using errcode = '42501';
  end if;

  select file.*
  into v_file
  from public.activity_files as file
  where file.id = p_file_id
    and file.user_id = v_user_id
  for update;

  if not found then
    raise exception 'ACTIVITY_FILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_file.status = 'processing'
     and v_file.processing_lease_expires_at > v_now then
    raise exception 'ACTIVITY_FILE_BUSY' using errcode = 'P0001';
  end if;

  if v_file.status not in ('uploaded', 'failed', 'processing', 'ready') then
    raise exception 'ACTIVITY_FILE_INVALID_STATE' using errcode = 'P0001';
  end if;

  select pg_catalog.jsonb_build_object(
    'hrMax', profile.hr_max,
    'ltHr', profile.lt_hr,
    'ltPower', profile.lt_power,
    'vt1Hr', profile.vt1_hr
  )
  into v_expected_thresholds
  from public.athlete_profiles as profile
  where profile.user_id = v_user_id;

  if not found then
    raise exception 'ACTIVITY_PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  if v_file.status = 'ready'
     and v_file.summary -> 'thresholds' is not distinct from v_expected_thresholds then
    raise exception 'ACTIVITY_FILE_ALREADY_READY' using errcode = 'P0001';
  end if;

  if v_file.status <> 'ready'
     and v_file.processing_attempt_count >= 5 then
    raise exception 'ACTIVITY_FILE_ATTEMPT_LIMIT' using errcode = 'P0001';
  end if;

  v_lease_token := pg_catalog.gen_random_uuid();
  v_attempt_number := (
    case
      when v_file.status = 'ready' then 1
      else v_file.processing_attempt_count + 1
    end
  )::smallint;

  update public.activity_files as file
  set
    status = 'processing',
    parse_error = null,
    summary = null,
    processed_at = null,
    content_sha256 = null,
    duplicate_of_file_id = null,
    analysis_version = null,
    analysis_revision = null,
    processing_attempt_count = v_attempt_number,
    processing_lease_token = v_lease_token,
    processing_lease_expires_at = v_now + interval '10 minutes',
    processing_started_at = v_now
  where file.id = p_file_id
    and file.user_id = v_user_id;

  insert into public.activity_processing_events (
    user_id,
    activity_file_id,
    event_type,
    attempt_number,
    detail,
    occurred_at
  )
  values (
    v_user_id,
    p_file_id,
    'claimed',
    v_attempt_number,
    case
      when v_file.status = 'ready' then pg_catalog.jsonb_build_object(
        'reanalysis', true,
        'previousAnalysisRevision', v_file.analysis_revision
      )
      else '{}'::jsonb
    end,
    v_now
  );

  return query
  select
    v_file.id,
    v_file.storage_path,
    v_file.file_type,
    v_file.size_bytes,
    v_lease_token;
end;
$$;

create or replace function public.finish_activity_file(
  p_file_id uuid,
  p_lease_token uuid,
  p_succeeded boolean,
  p_summary jsonb,
  p_parse_error text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid;
  v_file public.activity_files%rowtype;
  v_now timestamptz := statement_timestamp();
  v_summary jsonb;
  v_sha256 text;
  v_analyzer_version text;
  v_expected_thresholds jsonb;
  v_analysis_revision integer;
  v_duplicate_of_file_id uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'ACTIVITY_SERVICE_ROLE_REQUIRED' using errcode = '42501';
  end if;

  select file.*
  into v_file
  from public.activity_files as file
  where file.id = p_file_id
    and file.status = 'processing'
    and file.processing_lease_token = p_lease_token
  for update;

  if not found then
    return false;
  end if;

  v_user_id := v_file.user_id;

  if p_succeeded then
    if p_summary is null
       or jsonb_typeof(p_summary) <> 'object' then
      raise exception 'ACTIVITY_SUMMARY_REQUIRED' using errcode = '22023';
    end if;

    if pg_catalog.octet_length(p_summary::text) > 1048576 then
      raise exception 'ACTIVITY_SUMMARY_TOO_LARGE' using errcode = '22023';
    end if;

    -- Preserve nullable keys from the versioned ActivitySummary contract.
    -- Omitting them would make the API response and the persisted/reloaded
    -- representation structurally different.
    v_summary := p_summary;
    if coalesce(v_summary ->> 'schemaVersion', '') <> '1' then
      raise exception 'ACTIVITY_SUMMARY_VERSION_INVALID' using errcode = '22023';
    end if;

    select pg_catalog.jsonb_build_object(
      'hrMax', profile.hr_max,
      'ltHr', profile.lt_hr,
      'ltPower', profile.lt_power,
      'vt1Hr', profile.vt1_hr
    )
    into v_expected_thresholds
    from public.athlete_profiles as profile
    where profile.user_id = v_user_id;

    if not found then
      raise exception 'ACTIVITY_PROFILE_NOT_FOUND' using errcode = 'P0002';
    end if;

    if v_summary -> 'thresholds' is distinct from v_expected_thresholds then
      raise exception 'ACTIVITY_THRESHOLDS_STALE' using errcode = '22023';
    end if;

    v_analyzer_version := pg_catalog.left(
      coalesce(
        nullif(pg_catalog.btrim(v_summary ->> 'analyzerVersion'), ''),
        'activity-parser-v1'
      ),
      100
    );
    v_sha256 := pg_catalog.lower(
      nullif(
        pg_catalog.btrim(
          coalesce(
            v_summary ->> 'sourceSha256',
            v_summary ->> 'sha256'
          )
        ),
        ''
      )
    );
    if v_sha256 is null
       or v_sha256 !~ '^[0-9a-f]{64}$' then
      raise exception 'ACTIVITY_SHA256_INVALID' using errcode = '22023';
    end if;

    select coalesce(max(analysis.analysis_revision), 0) + 1
    into v_analysis_revision
    from public.activity_analyses as analysis
    where analysis.activity_file_id = p_file_id
      and analysis.user_id = v_user_id;

    -- Serialize same-owner/hash finishes so exactly one canonical row wins
    -- without making duplicate uploads fail their processing transaction.
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        v_user_id::text || ':' || v_sha256,
        1632874471
      )
    );

    select file.id
    into v_duplicate_of_file_id
    from public.activity_files as file
    where file.user_id = v_user_id
      and file.id <> p_file_id
      and file.status = 'ready'
      and file.content_sha256 = v_sha256
      and file.duplicate_of_file_id is null
    order by file.uploaded_at, file.id
    limit 1;

    update public.activity_files as file
    set
      status = 'ready',
      parse_error = null,
      summary = v_summary,
      processed_at = v_now,
      content_sha256 = v_sha256,
      duplicate_of_file_id = v_duplicate_of_file_id,
      analysis_version = v_analyzer_version,
      analysis_revision = v_analysis_revision,
      processing_lease_token = null,
      processing_lease_expires_at = null
    where file.id = p_file_id
      and file.user_id = v_user_id
      and file.status = 'processing'
      and file.processing_lease_token = p_lease_token;

    if not found then
      return false;
    end if;

    insert into public.activity_analyses (
      activity_file_id,
      user_id,
      analysis_revision,
      analyzer_version,
      threshold_snapshot,
      source_sha256,
      result,
      analyzed_at
    )
    values (
      p_file_id,
      v_user_id,
      v_analysis_revision,
      v_analyzer_version,
      v_expected_thresholds,
      v_sha256,
      v_summary,
      v_now
    );

    insert into public.activity_processing_events (
      user_id,
      activity_file_id,
      event_type,
      attempt_number,
      detail,
      occurred_at
    )
    values (
      v_user_id,
      p_file_id,
      'ready',
      v_file.processing_attempt_count,
      pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
        'analysisRevision', v_analysis_revision,
        'duplicateOfFileId', v_duplicate_of_file_id
      )),
      v_now
    );
  else
    update public.activity_files as file
    set
      status = 'failed',
      parse_error = pg_catalog.left(
        coalesce(
          nullif(pg_catalog.btrim(p_parse_error), ''),
          'Unknown activity parsing error'
        ),
        1000
      ),
      summary = null,
      processed_at = v_now,
      content_sha256 = null,
      duplicate_of_file_id = null,
      analysis_version = null,
      analysis_revision = null,
      processing_lease_token = null,
      processing_lease_expires_at = null
    where file.id = p_file_id
      and file.user_id = v_user_id
      and file.status = 'processing'
      and file.processing_lease_token = p_lease_token;

    if not found then
      return false;
    end if;

    insert into public.activity_processing_events (
      user_id,
      activity_file_id,
      event_type,
      attempt_number,
      detail,
      occurred_at
    )
    values (
      v_user_id,
      p_file_id,
      'failed',
      v_file.processing_attempt_count,
      pg_catalog.jsonb_build_object(
        'error',
        pg_catalog.left(
          coalesce(
            nullif(pg_catalog.btrim(p_parse_error), ''),
            'Unknown activity parsing error'
          ),
          1000
        )
      ),
      v_now
    );
  end if;

  return true;
end;
$$;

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
begin
  if v_user_id is null then
    raise exception 'ACTIVITY_AUTH_REQUIRED' using errcode = '42501';
  end if;

  if p_planned_session_id is not null then
    if p_planned_session_id !~
      '^[12][0-9]{3}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01]):(rest|easy|quality|hyrox|long|race)$' then
      raise exception 'ACTIVITY_SESSION_ID_INVALID' using errcode = '22023';
    end if;

    begin
      v_session_date := pg_catalog.left(p_planned_session_id, 10)::date;
    exception
      when datetime_field_overflow or invalid_datetime_format then
        raise exception 'ACTIVITY_SESSION_DATE_INVALID' using errcode = '22023';
    end;

    if pg_catalog.to_char(v_session_date, 'YYYY-MM-DD')
       <> pg_catalog.left(p_planned_session_id, 10) then
      raise exception 'ACTIVITY_SESSION_DATE_INVALID' using errcode = '22023';
    end if;
  end if;

  update public.activity_files as file
  set planned_session_id = p_planned_session_id
  where file.id = p_file_id
    and file.user_id = v_user_id
    and file.status = 'ready';

  return found;
end;
$$;

alter table public.activity_analyses enable row level security;
alter table public.activity_processing_events enable row level security;

drop policy if exists "activity_files_own_rows"
on public.activity_files;

drop policy if exists "activity_files_select_own"
on public.activity_files;

drop policy if exists "activity_files_insert_own"
on public.activity_files;

drop policy if exists "activity_files_delete_own"
on public.activity_files;

create policy "activity_files_select_own"
on public.activity_files for select
to authenticated
using ((select auth.uid()) = user_id);

create policy "activity_files_insert_own"
on public.activity_files for insert
to authenticated
with check (
  (select auth.uid()) = user_id
  and pg_catalog.split_part(storage_path, '/', 1)
    = (select auth.uid())::text
  and status = 'uploaded'
  and parse_error is null
  and summary is null
  and processed_at is null
  and planned_session_id is null
  and content_sha256 is null
  and duplicate_of_file_id is null
  and analysis_version is null
  and analysis_revision is null
  and processing_attempt_count = 0
  and processing_lease_token is null
  and processing_lease_expires_at is null
  and processing_started_at is null
);

create policy "activity_files_delete_own"
on public.activity_files for delete
to authenticated
using ((select auth.uid()) = user_id);

create policy "activity_analyses_select_own"
on public.activity_analyses for select
to authenticated
using ((select auth.uid()) = user_id);

create policy "activity_processing_events_select_own"
on public.activity_processing_events for select
to authenticated
using ((select auth.uid()) = user_id);

revoke all on table public.activity_files from public, anon, authenticated;
grant select, insert, delete on table public.activity_files to authenticated;

revoke all on table public.activity_analyses from public, anon, authenticated;
grant select on table public.activity_analyses to authenticated;

revoke all on table public.activity_processing_events
from public, anon, authenticated;
grant select on table public.activity_processing_events to authenticated;

revoke all on function public.claim_activity_file(uuid)
from public, anon, authenticated;
revoke all on function public.finish_activity_file(
  uuid,
  uuid,
  boolean,
  jsonb,
  text
)
from public, anon, authenticated, service_role;
revoke all on function public.set_activity_file_session(uuid, text)
from public, anon, authenticated;

grant execute on function public.claim_activity_file(uuid)
to authenticated;
grant execute on function public.finish_activity_file(
  uuid,
  uuid,
  boolean,
  jsonb,
  text
)
to service_role;
grant execute on function public.set_activity_file_session(uuid, text)
to authenticated;

-- Once processing starts, the object bytes used by the analyzer must not be
-- replaceable or removable behind an immutable result. Orphans and files still
-- in uploaded/failed states remain owner-manageable.
drop policy if exists "activity_storage_update_own"
on storage.objects;

create policy "activity_storage_update_own"
on storage.objects for update
to authenticated
using (
  bucket_id = 'activity-files'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and not exists (
    select 1
    from public.activity_files as file
    where file.user_id = (select auth.uid())
      and file.storage_path = name
      and file.status in ('processing', 'ready')
  )
)
with check (
  bucket_id = 'activity-files'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and not exists (
    select 1
    from public.activity_files as file
    where file.user_id = (select auth.uid())
      and file.storage_path = name
      and file.status in ('processing', 'ready')
  )
);

drop policy if exists "activity_storage_delete_own"
on storage.objects;

create policy "activity_storage_delete_own"
on storage.objects for delete
to authenticated
using (
  bucket_id = 'activity-files'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and not exists (
    select 1
    from public.activity_files as file
    where file.user_id = (select auth.uid())
      and file.storage_path = name
      and file.status in ('processing', 'ready')
  )
);
