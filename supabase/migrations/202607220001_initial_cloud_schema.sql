create extension if not exists pgcrypto;

create table if not exists public.athlete_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'Runner',
  age smallint check (age between 10 and 100),
  sex text,
  height_cm numeric(5, 2) check (height_cm > 0),
  weight_kg numeric(5, 2) not null check (weight_kg > 0),
  device_name text,
  work_load_note text,
  hyrox_day text not null default 'sat' check (hyrox_day in ('sat', 'sun')),
  threshold_measured_at date not null,
  threshold_source text not null,
  vo2_max numeric(5, 2) not null check (vo2_max between 10 and 100),
  hr_max smallint not null check (hr_max between 100 and 240),
  lt_hr smallint not null check (lt_hr between 100 and 240),
  lt_pace_seconds integer not null check (lt_pace_seconds > 0),
  lt_power numeric(7, 2) not null check (lt_power > 0),
  vt1_hr smallint check (vt1_hr between 80 and 240),
  vt1_pace_seconds integer check (vt1_pace_seconds > 0),
  vt2_hr smallint check (vt2_hr between 80 and 240),
  vt2_pace_seconds integer check (vt2_pace_seconds > 0),
  benchmark_distance_km numeric(7, 3) check (benchmark_distance_km > 0),
  benchmark_time_seconds integer check (benchmark_time_seconds > 0),
  benchmark_date date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.threshold_snapshots (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  measured_at date not null,
  source text not null,
  vo2_max numeric(5, 2) not null check (vo2_max between 10 and 100),
  hr_max smallint not null check (hr_max between 100 and 240),
  lt_hr smallint not null check (lt_hr between 100 and 240),
  lt_pace_seconds integer not null check (lt_pace_seconds > 0),
  lt_power numeric(7, 2) not null check (lt_power > 0),
  weight_kg numeric(5, 2) not null check (weight_kg > 0),
  vt1_hr smallint check (vt1_hr between 80 and 240),
  vt1_pace_seconds integer check (vt1_pace_seconds > 0),
  vt2_hr smallint check (vt2_hr between 80 and 240),
  vt2_pace_seconds integer check (vt2_pace_seconds > 0),
  created_at timestamptz not null default now()
);

create index if not exists threshold_snapshots_user_date_idx
  on public.threshold_snapshots (user_id, measured_at desc, created_at desc);

create table if not exists public.workout_checkins (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id text not null,
  planned_for date,
  rpe smallint not null check (rpe between 1 and 10),
  soreness smallint not null check (soreness between 0 and 5),
  sleep_hours numeric(4, 2) check (sleep_hours between 0 and 24),
  pain boolean not null default false,
  note text,
  actual_minutes integer check (actual_minutes between 0 and 1440),
  distance_km numeric(7, 3) check (distance_km between 0 and 1000),
  completed_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, session_id)
);

create index if not exists workout_checkins_user_completed_idx
  on public.workout_checkins (user_id, completed_at desc);

create table if not exists public.activity_files (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  original_name text not null,
  size_bytes bigint not null check (size_bytes > 0),
  storage_path text not null unique,
  file_type text not null check (file_type in ('fit', 'gpx', 'tcx')),
  status text not null default 'uploaded' check (status in ('uploaded', 'processing', 'ready', 'failed')),
  parse_error text,
  summary jsonb,
  uploaded_at timestamptz not null default now(),
  processed_at timestamptz
);

create index if not exists activity_files_user_uploaded_idx
  on public.activity_files (user_id, uploaded_at desc);

create table if not exists public.coach_ratings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  recommendation_id text not null,
  rating text not null check (rating in ('right', 'too_easy', 'too_hard')),
  created_at timestamptz not null default now(),
  unique (user_id, recommendation_id)
);

create table if not exists public.coach_recommendations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  engine text not null default 'local-rules-v1',
  engine_version text not null,
  inputs jsonb not null default '{}'::jsonb,
  recommendation jsonb not null,
  safety_locked boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists coach_recommendations_user_created_idx
  on public.coach_recommendations (user_id, created_at desc);

create or replace function public.sub2_set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists athlete_profiles_set_updated_at on public.athlete_profiles;
create trigger athlete_profiles_set_updated_at
before update on public.athlete_profiles
for each row execute function public.sub2_set_updated_at();

drop trigger if exists workout_checkins_set_updated_at on public.workout_checkins;
create trigger workout_checkins_set_updated_at
before update on public.workout_checkins
for each row execute function public.sub2_set_updated_at();

create or replace function public.sub2_handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.athlete_profiles (
    user_id,
    display_name,
    age,
    sex,
    height_cm,
    weight_kg,
    device_name,
    work_load_note,
    hyrox_day,
    threshold_measured_at,
    threshold_source,
    vo2_max,
    hr_max,
    lt_hr,
    lt_pace_seconds,
    lt_power
  ) values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'display_name', 'อ๊อฟ'),
    31,
    'male',
    176,
    74,
    'Forerunner 965 + HRM 600',
    'งานหนัก 2–3 วัน/สัปดาห์',
    'sat',
    date '2026-06-10',
    'Garmin Threshold',
    41,
    209,
    192,
    353,
    299
  )
  on conflict (user_id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_sub2_auth_user_created on auth.users;
create trigger on_sub2_auth_user_created
after insert on auth.users
for each row execute function public.sub2_handle_new_user();

create or replace function public.record_threshold(
  p_measured_at date,
  p_source text,
  p_vo2_max numeric,
  p_hr_max smallint,
  p_lt_hr smallint,
  p_lt_pace_seconds integer,
  p_lt_power numeric,
  p_weight_kg numeric,
  p_vt1_hr smallint,
  p_vt1_pace_seconds integer,
  p_vt2_hr smallint,
  p_vt2_pace_seconds integer
)
returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  snapshot_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  update public.athlete_profiles
  set
    threshold_measured_at = p_measured_at,
    threshold_source = p_source,
    vo2_max = p_vo2_max,
    hr_max = p_hr_max,
    lt_hr = p_lt_hr,
    lt_pace_seconds = p_lt_pace_seconds,
    lt_power = p_lt_power,
    weight_kg = p_weight_kg,
    vt1_hr = p_vt1_hr,
    vt1_pace_seconds = p_vt1_pace_seconds,
    vt2_hr = p_vt2_hr,
    vt2_pace_seconds = p_vt2_pace_seconds
  where user_id = auth.uid();

  if not found then
    raise exception 'Athlete profile not found';
  end if;

  insert into public.threshold_snapshots (
    user_id,
    measured_at,
    source,
    vo2_max,
    hr_max,
    lt_hr,
    lt_pace_seconds,
    lt_power,
    weight_kg,
    vt1_hr,
    vt1_pace_seconds,
    vt2_hr,
    vt2_pace_seconds
  ) values (
    auth.uid(),
    p_measured_at,
    p_source,
    p_vo2_max,
    p_hr_max,
    p_lt_hr,
    p_lt_pace_seconds,
    p_lt_power,
    p_weight_kg,
    p_vt1_hr,
    p_vt1_pace_seconds,
    p_vt2_hr,
    p_vt2_pace_seconds
  ) returning id into snapshot_id;

  return snapshot_id;
end;
$$;

revoke execute on function public.record_threshold(date, text, numeric, smallint, smallint, integer, numeric, numeric, smallint, integer, smallint, integer) from public, anon;
grant execute on function public.record_threshold(date, text, numeric, smallint, smallint, integer, numeric, numeric, smallint, integer, smallint, integer) to authenticated;

alter table public.athlete_profiles enable row level security;
alter table public.threshold_snapshots enable row level security;
alter table public.workout_checkins enable row level security;
alter table public.activity_files enable row level security;
alter table public.coach_ratings enable row level security;
alter table public.coach_recommendations enable row level security;

create policy "athlete_profiles_own_rows"
on public.athlete_profiles for all
to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

create policy "threshold_snapshots_select_own"
on public.threshold_snapshots for select
to authenticated
using ((select auth.uid()) = user_id);

create policy "threshold_snapshots_insert_own"
on public.threshold_snapshots for insert
to authenticated
with check ((select auth.uid()) = user_id);

create policy "workout_checkins_own_rows"
on public.workout_checkins for all
to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

create policy "activity_files_own_rows"
on public.activity_files for all
to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

create policy "coach_ratings_own_rows"
on public.coach_ratings for all
to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

create policy "coach_recommendations_own_rows"
on public.coach_recommendations for all
to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'activity-files',
  'activity-files',
  false,
  52428800,
  array[
    'application/octet-stream',
    'application/gpx+xml',
    'application/xml',
    'text/xml',
    'application/vnd.garmin.tcx+xml'
  ]
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy "activity_storage_select_own"
on storage.objects for select
to authenticated
using (
  bucket_id = 'activity-files'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

create policy "activity_storage_insert_own"
on storage.objects for insert
to authenticated
with check (
  bucket_id = 'activity-files'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

create policy "activity_storage_update_own"
on storage.objects for update
to authenticated
using (
  bucket_id = 'activity-files'
  and (storage.foldername(name))[1] = (select auth.uid())::text
)
with check (
  bucket_id = 'activity-files'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

create policy "activity_storage_delete_own"
on storage.objects for delete
to authenticated
using (
  bucket_id = 'activity-files'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);
