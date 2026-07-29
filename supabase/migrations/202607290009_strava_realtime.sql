-- Keep an open training dashboard fresh when Strava webhook events insert,
-- update, or soft-delete a normalized activity.
do $$
begin
  if not exists (
    select 1
    from pg_catalog.pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'strava_activities'
  ) then
    alter publication supabase_realtime add table public.strava_activities;
  end if;
end
$$;
