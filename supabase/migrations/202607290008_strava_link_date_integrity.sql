-- A service-side Strava refresh can update the provider's local activity date.
-- Keep a previously linked plan from silently crossing calendar days if that
-- happens after the owner-facing link RPC has already validated the match.
alter table public.strava_activities
  add constraint strava_activities_link_date_check
  check (
    planned_session_id is null
    or pg_catalog.left(planned_session_id, 10) = activity_date::text
  );
