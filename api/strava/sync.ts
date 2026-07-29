import type { SupabaseClient } from "@supabase/supabase-js";
import {
  athleteThresholds,
  authenticateStravaRequest,
  buildStravaActivityRow,
  defaultStravaSyncAfter,
  fetchConnection,
  fetchStravaActivityBundle,
  freshStravaConnection,
  hasRequiredStravaScopes,
  jsonResponse,
  listRecentStravaActivities,
  loadStravaConfiguration,
  normalizeStravaScopes,
  parseSyncRequest,
  responseForError,
  StravaHttpError,
  type ImportedStravaActivity,
  type StravaConnectionRow,
  type StravaSyncResult,
  upsertStravaActivity,
} from "../_lib/strava.js";

async function optionalSyncBody(request: Request) {
  const text = await request.text();
  if (!text.trim()) return {};
  const contentType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    throw new StravaHttpError(400, "Expected an application/json request body.", "REQUEST_INVALID");
  }
  try {
    const value = JSON.parse(text) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Expected a JSON object.");
    }
    return value;
  } catch {
    throw new StravaHttpError(400, "Request body is not valid JSON.", "REQUEST_INVALID");
  }
}

async function existingActivityIds(
  serviceClient: SupabaseClient,
  userId: string,
  activityIds: number[],
) {
  if (!activityIds.length) return new Set<string>();
  const { data, error } = await serviceClient
    .from("strava_activities")
    .select("strava_activity_id")
    .eq("user_id", userId)
    .in("strava_activity_id", activityIds);
  if (error) throw error;
  return new Set((data || []).map((row) => String(row.strava_activity_id)));
}

function connectionPayload(row: StravaConnectionRow) {
  const athlete = row.athlete_json || {};
  const name = [
    typeof athlete.firstname === "string" ? athlete.firstname.trim() : "",
    typeof athlete.lastname === "string" ? athlete.lastname.trim() : "",
  ].filter(Boolean).join(" ")
    || (typeof athlete.username === "string" ? athlete.username.trim() : "")
    || "Strava athlete";
  const profileImageUrl = typeof athlete.profile === "string" && athlete.profile.trim()
    ? athlete.profile.trim()
    : typeof athlete.profile_medium === "string" && athlete.profile_medium.trim()
      ? athlete.profile_medium.trim()
      : null;
  return {
    status: row.status,
    athleteId: String(row.strava_athlete_id),
    athleteName: name,
    profileImageUrl,
    scope: normalizeStravaScopes(row.granted_scopes),
    connectedAt: row.connected_at ?? null,
    lastSyncedAt: row.last_synced_at ?? null,
    automaticSync: row.automatic_sync !== false,
  };
}

async function saveLastSync(
  serviceClient: SupabaseClient,
  userId: string,
  syncedAt: string,
) {
  const { data, error } = await serviceClient
    .from("strava_connections")
    .update({
      status: "connected",
      last_synced_at: syncedAt,
      revoked_at: null,
    })
    .eq("user_id", userId)
    .neq("status", "revoked")
    .select("*")
    .single();
  if (error) throw error;
  return data as StravaConnectionRow;
}

function importedActivityPayload(imported: ImportedStravaActivity, persistedId: unknown) {
  return {
    id: String(persistedId),
    stravaActivityId: String(imported.activityId),
    activityDate: imported.summary.activityDate,
    name: imported.summary.name,
    sport: imported.summary.sport,
    source: "strava",
  };
}

async function handleSync(request: Request) {
  const configuration = loadStravaConfiguration();
  if ("error" in configuration) return jsonResponse({ error: configuration.error }, 503);

  try {
    const authentication = await authenticateStravaRequest(request, configuration);
    const body = parseSyncRequest(await optionalSyncBody(request));
    const connection = await freshStravaConnection(
      authentication.serviceClient,
      authentication.user.id,
      configuration,
    );
    const grantedScopes = normalizeStravaScopes(connection.row.granted_scopes);
    if (!hasRequiredStravaScopes(grantedScopes)) {
      throw new StravaHttpError(
        409,
        "Reconnect Strava and grant access to all activities before syncing.",
        "STRAVA_SCOPE_INSUFFICIENT",
      );
    }

    const thresholds = await athleteThresholds(
      authentication.serviceClient,
      authentication.user.id,
    );
    const after = body.after ?? defaultStravaSyncAfter(connection.row.last_synced_at);
    const listed = await listRecentStravaActivities(
      connection.accessToken,
      after,
      body.maxActivities,
    );
    const activityIds = listed.map((activity) => activity.id);
    const existing = await existingActivityIds(
      authentication.serviceClient,
      authentication.user.id,
      activityIds,
    );
    const result: StravaSyncResult = {
      imported: 0,
      updated: 0,
      deleted: 0,
      skipped: 0,
      failed: 0,
    };
    const activities: ReturnType<typeof importedActivityPayload>[] = [];
    const syncedAt = new Date().toISOString();

    for (const listedActivity of listed) {
      try {
        const bundle = await fetchStravaActivityBundle(
          connection.accessToken,
          listedActivity.id,
        );
        const imported = buildStravaActivityRow(
          authentication.user.id,
          connection.row.strava_athlete_id,
          bundle,
          thresholds,
          syncedAt,
        );
        const persisted = await upsertStravaActivity(
          authentication.serviceClient,
          imported,
        );
        if (existing.has(String(imported.activityId))) result.updated += 1;
        else result.imported += 1;
        activities.push(importedActivityPayload(imported, persisted.id));
      } catch (error) {
        if (
          error instanceof StravaHttpError
          && (error.status === 401 || error.status === 429)
        ) {
          throw error;
        }
        result.failed += 1;
        console.error("[strava.sync] Activity import failed", {
          activityId: listedActivity.id,
          error: error instanceof Error ? error.message.slice(0, 500) : "Unknown import error",
        });
      }
    }

    const savedConnection = result.failed === 0
      ? await saveLastSync(
          authentication.serviceClient,
          authentication.user.id,
          syncedAt,
        )
      : await fetchConnection(
          authentication.serviceClient,
          authentication.user.id,
        );
    if (!savedConnection || savedConnection.status === "revoked") {
      throw new StravaHttpError(
        409,
        "Strava was disconnected while syncing.",
        "STRAVA_NOT_CONNECTED",
      );
    }
    return jsonResponse({
      sync: result,
      activities,
      connection: connectionPayload(savedConnection),
    });
  } catch (error) {
    return responseForError(error);
  }
}

export default {
  async fetch(request: Request) {
    if (request.method !== "POST") {
      return jsonResponse({ error: "Method not allowed." }, 405, { Allow: "POST" });
    }
    return handleSync(request);
  },
};
