-- Keep the last known-good analysis available while a ready activity is being
-- reprocessed. Retry accounting is scoped to the requested analyzer/threshold
-- target so a bad target can stop after five attempts without blocking a future
-- target.
alter table public.activity_files
  add column if not exists reanalysis_target jsonb,
  add column if not exists reanalysis_attempt_count smallint not null default 0,
  add column if not exists reanalysis_last_error text,
  add column if not exists reanalysis_failed_at timestamptz;

-- Migration 004 destructively cleared a ready row before reanalysis. If such a
-- row is currently processing or failed, recover its newest immutable analysis
-- before installing the durable state machine. Any in-flight lease on a
-- recovered row is intentionally invalidated; its worker will receive false
-- from finish_activity_file and the current target can be claimed again.
with latest_analysis as (
  select distinct on (analysis.activity_file_id)
    analysis.activity_file_id,
    analysis.analysis_revision,
    analysis.analyzer_version,
    analysis.source_sha256,
    analysis.result,
    analysis.analyzed_at
  from public.activity_analyses as analysis
  order by
    analysis.activity_file_id,
    analysis.analysis_revision desc
)
update public.activity_files as file
set
  status = 'ready',
  parse_error = null,
  summary = latest.result,
  processed_at = latest.analyzed_at,
  content_sha256 = latest.source_sha256,
  duplicate_of_file_id = null,
  analysis_version = latest.analyzer_version,
  analysis_revision = latest.analysis_revision,
  processing_attempt_count = 0,
  processing_lease_token = null,
  processing_lease_expires_at = null,
  processing_started_at = null,
  reanalysis_target = null,
  reanalysis_attempt_count = 0,
  reanalysis_last_error = null,
  reanalysis_failed_at = null
from latest_analysis as latest
where file.id = latest.activity_file_id
  and file.status in ('processing', 'failed')
  and pg_catalog.jsonb_typeof(latest.result) = 'object'
  and coalesce(latest.result ->> 'schemaVersion', '') = '1'
  and coalesce(
    pg_catalog.jsonb_typeof(latest.result -> 'thresholds'),
    ''
  ) = 'object';

-- Older finish_activity_file versions left processing_started_at populated on
-- terminal rows. Normalize it before tightening the lifecycle constraint.
update public.activity_files
set processing_started_at = null
where status <> 'processing'
  and processing_started_at is not null;

-- Rebuild duplicate provenance after recovering previously good rows. This
-- also removes legacy duplicate chains: every duplicate points directly to the
-- oldest ready canonical row for the same owner and source hash.
update public.activity_files
set duplicate_of_file_id = null
where status = 'ready'
  and duplicate_of_file_id is not null;

with ranked_files as (
  select
    file.id,
    pg_catalog.first_value(file.id) over (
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

alter table public.activity_files
  drop constraint if exists activity_files_processing_state_check;

alter table public.activity_files
  drop constraint if exists activity_files_reanalysis_attempt_count_check;

alter table public.activity_files
  add constraint activity_files_reanalysis_attempt_count_check
  check (reanalysis_attempt_count between 0 and 5);

alter table public.activity_files
  drop constraint if exists activity_files_reanalysis_metadata_check;

alter table public.activity_files
  add constraint activity_files_reanalysis_metadata_check
  check (
    (
      reanalysis_target is null
      and reanalysis_attempt_count = 0
      and reanalysis_last_error is null
      and reanalysis_failed_at is null
    )
    or (
      status in ('ready', 'processing')
      and summary is not null
      and analysis_version is not null
      and analysis_revision is not null
      and pg_catalog.jsonb_typeof(reanalysis_target) = 'object'
      and coalesce(
        pg_catalog.jsonb_typeof(reanalysis_target -> 'thresholds'),
        ''
      ) = 'object'
      and nullif(
        pg_catalog.btrim(reanalysis_target ->> 'analyzerVersion'),
        ''
      ) is not null
      and reanalysis_target ->> 'schemaVersion' = '1'
      and reanalysis_attempt_count between 1 and 5
      and (
        (
          status = 'processing'
          and reanalysis_last_error is null
          and reanalysis_failed_at is null
        )
        or (
          status = 'ready'
          and reanalysis_last_error is not null
          and reanalysis_failed_at is not null
        )
      )
    )
  );

-- A processing row with no summary is an initial analysis. A processing row
-- with a valid summary is a reanalysis and retains every last-good projection
-- field until a new revision commits.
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
      and reanalysis_target is null
      and processing_lease_token is not null
      and processing_lease_expires_at is not null
      and processing_started_at is not null
      and processing_lease_expires_at > processing_started_at
    )
    or (
      status = 'processing'
      and summary is not null
      and parse_error is null
      and processed_at is not null
      and analysis_version is not null
      and analysis_revision is not null
      and coalesce(summary ->> 'schemaVersion', '') = '1'
      and coalesce(
        pg_catalog.jsonb_typeof(summary -> 'thresholds'),
        ''
      ) = 'object'
      and reanalysis_target is not null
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
      and coalesce(
        pg_catalog.jsonb_typeof(summary -> 'thresholds'),
        ''
      ) = 'object'
      and processing_lease_token is null
      and processing_lease_expires_at is null
      and processing_started_at is null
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
      and reanalysis_target is null
      and processing_lease_token is null
      and processing_lease_expires_at is null
      and processing_started_at is null
    )
  );

create index if not exists activity_files_user_uploaded_cursor_idx
  on public.activity_files (user_id, uploaded_at desc, id desc);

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
  v_expected_target jsonb;
  v_is_reanalysis boolean;
  v_current_analyzer_version constant text := 'activity-parser-v1';
  v_current_schema_version constant smallint := 1;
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

  v_expected_target := pg_catalog.jsonb_build_object(
    'analyzerVersion', v_current_analyzer_version,
    'schemaVersion', v_current_schema_version,
    'thresholds', v_expected_thresholds
  );

  if v_file.status = 'ready'
     and v_file.summary -> 'thresholds'
       is not distinct from v_expected_thresholds
     and coalesce(v_file.summary ->> 'schemaVersion', '')
       = v_current_schema_version::text
     and coalesce(v_file.summary ->> 'analyzerVersion', '')
       = v_current_analyzer_version then
    raise exception 'ACTIVITY_FILE_ALREADY_READY' using errcode = 'P0001';
  end if;

  v_is_reanalysis := (
    v_file.summary is not null
    and v_file.analysis_version is not null
    and v_file.analysis_revision is not null
  );

  if v_is_reanalysis then
    if v_file.reanalysis_target is not distinct from v_expected_target
       and v_file.reanalysis_attempt_count >= 5 then
      raise exception 'ACTIVITY_FILE_ATTEMPT_LIMIT' using errcode = 'P0001';
    end if;

    v_attempt_number := (
      case
        when v_file.reanalysis_target is not distinct from v_expected_target
          then v_file.reanalysis_attempt_count + 1
        else 1
      end
    )::smallint;
  else
    if v_file.processing_attempt_count >= 5 then
      raise exception 'ACTIVITY_FILE_ATTEMPT_LIMIT' using errcode = 'P0001';
    end if;
    v_attempt_number := (v_file.processing_attempt_count + 1)::smallint;
  end if;

  v_lease_token := pg_catalog.gen_random_uuid();

  update public.activity_files as file
  set
    status = 'processing',
    parse_error = null,
    summary = case
      when v_is_reanalysis then v_file.summary
      else null
    end,
    processed_at = case
      when v_is_reanalysis then v_file.processed_at
      else null
    end,
    content_sha256 = case
      when v_is_reanalysis then v_file.content_sha256
      else null
    end,
    duplicate_of_file_id = case
      when v_is_reanalysis then v_file.duplicate_of_file_id
      else null
    end,
    analysis_version = case
      when v_is_reanalysis then v_file.analysis_version
      else null
    end,
    analysis_revision = case
      when v_is_reanalysis then v_file.analysis_revision
      else null
    end,
    processing_attempt_count = v_attempt_number,
    processing_lease_token = v_lease_token,
    processing_lease_expires_at = v_now + interval '10 minutes',
    processing_started_at = v_now,
    reanalysis_target = case
      when v_is_reanalysis then v_expected_target
      else null
    end,
    reanalysis_attempt_count = case
      when v_is_reanalysis then v_attempt_number
      else 0
    end,
    reanalysis_last_error = null,
    reanalysis_failed_at = null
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
      when v_is_reanalysis then pg_catalog.jsonb_build_object(
        'reanalysis', true,
        'previousAnalysisRevision', v_file.analysis_revision,
        'target', v_expected_target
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
  v_expected_target jsonb;
  v_analysis_revision integer;
  v_duplicate_of_file_id uuid;
  v_is_reanalysis boolean;
  v_safe_error text;
  v_current_analyzer_version constant text := 'activity-parser-v1';
  v_current_schema_version constant smallint := 1;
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
  v_is_reanalysis := (
    v_file.summary is not null
    and v_file.analysis_version is not null
    and v_file.analysis_revision is not null
  );
  v_safe_error := pg_catalog.left(
    coalesce(
      nullif(pg_catalog.btrim(p_parse_error), ''),
      'Unknown activity parsing error'
    ),
    1000
  );

  if p_succeeded then
    if p_summary is null
       or pg_catalog.jsonb_typeof(p_summary) <> 'object' then
      raise exception 'ACTIVITY_SUMMARY_REQUIRED' using errcode = '22023';
    end if;

    if pg_catalog.octet_length(p_summary::text) > 1048576 then
      raise exception 'ACTIVITY_SUMMARY_TOO_LARGE' using errcode = '22023';
    end if;

    v_summary := p_summary;
    if coalesce(v_summary ->> 'schemaVersion', '')
       <> v_current_schema_version::text then
      raise exception 'ACTIVITY_SUMMARY_VERSION_INVALID'
        using errcode = '22023';
    end if;

    v_analyzer_version := pg_catalog.left(
      coalesce(
        nullif(pg_catalog.btrim(v_summary ->> 'analyzerVersion'), ''),
        v_current_analyzer_version
      ),
      100
    );
    if v_analyzer_version <> v_current_analyzer_version then
      raise exception 'ACTIVITY_ANALYZER_VERSION_INVALID'
        using errcode = '22023';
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

    v_expected_target := pg_catalog.jsonb_build_object(
      'analyzerVersion', v_current_analyzer_version,
      'schemaVersion', v_current_schema_version,
      'thresholds', v_expected_thresholds
    );

    if v_summary -> 'thresholds' is distinct from v_expected_thresholds then
      raise exception 'ACTIVITY_THRESHOLDS_STALE' using errcode = '22023';
    end if;

    if v_is_reanalysis
       and v_file.reanalysis_target is distinct from v_expected_target then
      raise exception 'ACTIVITY_REANALYSIS_TARGET_STALE'
        using errcode = '22023';
    end if;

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

    if v_is_reanalysis
       and v_file.content_sha256 is not null
       and v_sha256 <> v_file.content_sha256 then
      raise exception 'ACTIVITY_SOURCE_CHANGED' using errcode = '22023';
    end if;

    select coalesce(max(analysis.analysis_revision), 0) + 1
    into v_analysis_revision
    from public.activity_analyses as analysis
    where analysis.activity_file_id = p_file_id
      and analysis.user_id = v_user_id;

    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        v_user_id::text || ':' || v_sha256,
        1632874471
      )
    );

    if v_is_reanalysis then
      v_duplicate_of_file_id := v_file.duplicate_of_file_id;
    else
      select file.id
      into v_duplicate_of_file_id
      from public.activity_files as file
      where file.user_id = v_user_id
        and file.id <> p_file_id
        and file.status in ('ready', 'processing')
        and file.summary is not null
        and file.content_sha256 = v_sha256
        and file.duplicate_of_file_id is null
      order by file.uploaded_at, file.id
      limit 1;
    end if;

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
      processing_lease_expires_at = null,
      processing_started_at = null,
      reanalysis_target = null,
      reanalysis_attempt_count = 0,
      reanalysis_last_error = null,
      reanalysis_failed_at = null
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
      analysis_schema_version,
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
      v_current_schema_version,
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
        'duplicateOfFileId', v_duplicate_of_file_id,
        'reanalysis', case when v_is_reanalysis then true else null end,
        'previousAnalysisRevision', case
          when v_is_reanalysis then v_file.analysis_revision
          else null
        end
      )),
      v_now
    );
  elsif v_is_reanalysis then
    -- A reanalysis failure is a failed candidate, not a failed activity. Keep
    -- the last known-good summary, link, content hash, duplicate pointer and
    -- revision visible, and persist the target/error for bounded retries.
    update public.activity_files as file
    set
      status = 'ready',
      parse_error = null,
      processing_lease_token = null,
      processing_lease_expires_at = null,
      processing_started_at = null,
      reanalysis_last_error = v_safe_error,
      reanalysis_failed_at = v_now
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
        'error', v_safe_error,
        'reanalysis', true,
        'retainedAnalysisRevision', v_file.analysis_revision,
        'target', v_file.reanalysis_target
      ),
      v_now
    );
  else
    update public.activity_files as file
    set
      status = 'failed',
      parse_error = v_safe_error,
      summary = null,
      processed_at = v_now,
      content_sha256 = null,
      duplicate_of_file_id = null,
      analysis_version = null,
      analysis_revision = null,
      processing_lease_token = null,
      processing_lease_expires_at = null,
      processing_started_at = null,
      reanalysis_target = null,
      reanalysis_attempt_count = 0,
      reanalysis_last_error = null,
      reanalysis_failed_at = null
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
      pg_catalog.jsonb_build_object('error', v_safe_error),
      v_now
    );
  end if;

  return true;
end;
$$;

-- Minimal, owner-scoped inventory for resumable backfill. It deliberately
-- returns neither storage paths nor full summaries. Callers page by the final
-- uploaded_at/id pair and submit each id to the existing process API.
create or replace function public.list_activity_backfill_candidates(
  p_before_uploaded_at timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 25
)
returns table (
  id uuid,
  status text,
  reason text,
  uploaded_at timestamptz,
  attempt_count smallint
)
language sql
stable
security invoker
set search_path = ''
as $$
  with target as (
    select pg_catalog.jsonb_build_object(
      'analyzerVersion', 'activity-parser-v1',
      'schemaVersion', 1,
      'thresholds', pg_catalog.jsonb_build_object(
        'hrMax', profile.hr_max,
        'ltHr', profile.lt_hr,
        'ltPower', profile.lt_power,
        'vt1Hr', profile.vt1_hr
      )
    ) as value
    from public.athlete_profiles as profile
    where profile.user_id = auth.uid()
  ),
  candidates as (
    select
      file.id,
      file.status,
      case
        when file.status = 'uploaded' then 'uploaded'
        when file.status = 'failed' then 'retry_failed'
        when file.status = 'processing' then 'expired_lease'
        when coalesce(file.summary ->> 'analyzerVersion', '')
          <> 'activity-parser-v1' then 'analyzer_changed'
        when coalesce(file.summary ->> 'schemaVersion', '') <> '1'
          then 'schema_changed'
        else 'thresholds_changed'
      end as reason,
      file.uploaded_at,
      case
        when file.summary is not null
          then file.reanalysis_attempt_count
        else file.processing_attempt_count
      end::smallint as attempt_count
    from public.activity_files as file
    cross join target
    where file.user_id = auth.uid()
      and (
        (
          file.status in ('uploaded', 'failed')
          and file.processing_attempt_count < 5
        )
        or (
          file.status = 'processing'
          and file.processing_lease_expires_at <= statement_timestamp()
          and (
            (
              file.summary is null
              and file.processing_attempt_count < 5
            )
            or (
              file.summary is not null
              and (
                file.reanalysis_target is distinct from target.value
                or file.reanalysis_attempt_count < 5
              )
            )
          )
        )
        or (
          file.status = 'ready'
          and (
            file.summary -> 'thresholds'
              is distinct from target.value -> 'thresholds'
            or coalesce(file.summary ->> 'analyzerVersion', '')
              <> target.value ->> 'analyzerVersion'
            or coalesce(file.summary ->> 'schemaVersion', '')
              <> target.value ->> 'schemaVersion'
          )
          and not (
            file.reanalysis_target is not distinct from target.value
            and file.reanalysis_attempt_count >= 5
          )
        )
      )
      and (
        p_before_uploaded_at is null
        or file.uploaded_at < p_before_uploaded_at
        or (
          file.uploaded_at = p_before_uploaded_at
          and (
            p_before_id is null
            or file.id < p_before_id
          )
        )
      )
  )
  select
    candidate.id,
    candidate.status,
    candidate.reason,
    candidate.uploaded_at,
    candidate.attempt_count
  from candidates as candidate
  order by candidate.uploaded_at desc, candidate.id desc
  limit least(greatest(coalesce(p_limit, 25), 1), 50);
$$;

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
revoke all on function public.list_activity_backfill_candidates(
  timestamptz,
  uuid,
  integer
)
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
grant execute on function public.list_activity_backfill_candidates(
  timestamptz,
  uuid,
  integer
)
to authenticated;
