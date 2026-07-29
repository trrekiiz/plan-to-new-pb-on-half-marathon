import type { SupabaseClient } from "@supabase/supabase-js";
import {
  createServerActivityAutoMatcher,
  type StravaAutoMatchRow,
} from "../_lib/activity-auto-match.js";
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
  listStravaActivityBatch,
  loadStravaConfiguration,
  normalizeStravaScopes,
  parseSyncRequest,
  reanalyzeStoredStravaActivity,
  responseForError,
  shouldSkipExistingStravaBackfillActivity,
  STRAVA_SYNC_MAX_BATCHES,
  StravaHttpError,
  type ImportedStravaActivity,
  type StoredStravaActivity,
  type StravaConnectionRow,
  type StravaSyncCursor,
  type StravaSyncProgress,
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
    historyBackfilledAt: row.history_backfilled_at ?? null,
    automaticSync: row.automatic_sync !== false,
  };
}

async function saveLastSync(
  serviceClient: SupabaseClient,
  userId: string,
  syncedAt: string,
  markHistoryBackfilled: boolean,
) {
  const { data, error } = await serviceClient
    .from("strava_connections")
    .update({
      status: "connected",
      last_synced_at: syncedAt,
      ...(markHistoryBackfilled ? { history_backfilled_at: syncedAt } : {}),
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
  return summaryActivityPayload(
    persistedId,
    imported.activityId,
    imported.summary,
  );
}

function summaryActivityPayload(
  persistedId: unknown,
  activityId: number | string,
  summary: ImportedStravaActivity["summary"],
) {
  return {
    id: String(persistedId),
    stravaActivityId: String(activityId),
    activityDate: summary.activityDate,
    name: summary.name,
    sport: summary.sport,
    source: "strava",
  };
}

function emptySyncResult(): StravaSyncResult {
  return {
    imported: 0,
    updated: 0,
    deleted: 0,
    skipped: 0,
    failed: 0,
  };
}

async function reanalyzeStoredActivities(
  serviceClient: SupabaseClient,
  userId: string,
  thresholds: Awaited<ReturnType<typeof athleteThresholds>>,
  cursor: Extract<StravaSyncCursor, { mode: "reanalyze" }> | null,
  batchSize: number,
) {
  const offset = cursor?.offset ?? 0;
  const { data, error, count } = await serviceClient
    .from("strava_activities")
    .select(
      "id,user_id,strava_activity_id,strava_athlete_id,source_payload,summary",
      { count: "exact" },
    )
    .eq("user_id", userId)
    .is("deleted_at", null)
    .order("start_date", { ascending: false })
    .order("id", { ascending: false })
    .range(offset, offset + batchSize);
  if (error) throw error;

  const page = (data || []).slice(0, batchSize) as StoredStravaActivity[];
  const result = emptySyncResult();
  const activities: ReturnType<typeof summaryActivityPayload>[] = [];
  for (const stored of page) {
    try {
      if (stored.user_id !== userId) {
        throw new StravaHttpError(
          403,
          "Stored Strava activity does not belong to this user.",
          "STRAVA_ACTIVITY_OWNER_MISMATCH",
        );
      }
      const summary = reanalyzeStoredStravaActivity(stored, thresholds);
      const { data: updated, error: updateError } = await serviceClient
        .from("strava_activities")
        .update({ summary })
        .eq("id", stored.id)
        .eq("user_id", userId)
        .eq("strava_activity_id", stored.strava_activity_id)
        .select("id")
        .single();
      if (updateError) throw updateError;
      result.updated += 1;
      activities.push(summaryActivityPayload(
        updated.id,
        stored.strava_activity_id,
        summary,
      ));
    } catch (activityError) {
      result.failed += 1;
      console.error("[strava.sync] Stored activity reanalysis failed", {
        activityId: String(stored.strava_activity_id),
        error: activityError instanceof Error
          ? activityError.message.slice(0, 500)
          : "Unknown reanalysis error",
      });
    }
  }

  const processedTotal = offset + page.length;
  const failedTotal = (cursor?.failed ?? 0) + result.failed;
  const hasMore = typeof count === "number"
    ? processedTotal < count
    : (data || []).length > batchSize;
  if (hasMore && processedTotal >= STRAVA_SYNC_MAX_BATCHES * batchSize) {
    throw new StravaHttpError(
      409,
      "Stored Strava reanalysis exceeds the bounded history limit.",
      "STRAVA_REANALYSIS_WINDOW_TOO_LARGE",
    );
  }
  const nextCursor: StravaSyncCursor | null = hasMore
    ? {
        version: 1,
        mode: "reanalyze",
        offset: processedTotal,
        batchSize,
        processed: processedTotal,
        failed: failedTotal,
      }
    : null;
  const progress: StravaSyncProgress = {
    mode: "reanalyze",
    batchSize,
    processed: page.length,
    processedTotal,
    failedTotal,
    total: typeof count === "number" ? count : null,
    hasMore,
    nextCursor,
  };
  return { result, activities, progress };
}

async function importStravaBatch(
  serviceClient: SupabaseClient,
  userId: string,
  activityMatcher: ReturnType<typeof createServerActivityAutoMatcher>,
  connection: Awaited<ReturnType<typeof freshStravaConnection>>,
  thresholds: Awaited<ReturnType<typeof athleteThresholds>>,
  cursor: Extract<StravaSyncCursor, { mode: "sync" }> | null,
  requestedAfter: number | null,
  batchSize: number,
) {
    const historyBackfill = !connection.row.history_backfilled_at
      && (cursor?.historyBackfill ?? requestedAfter === null);
    const after = cursor?.after
      ?? requestedAfter
      ?? defaultStravaSyncAfter(
        connection.row.last_synced_at,
        Date.now() / 1000,
        connection.row.history_backfilled_at,
      );
    const before = cursor?.before ?? Math.floor(Date.now() / 1000) + 1;
    if (after >= before) {
      throw new StravaHttpError(
        400,
        "Strava sync window is invalid.",
        "REQUEST_INVALID",
      );
    }
    const page = cursor?.page ?? 1;
    const listedBatch = await listStravaActivityBatch(
      connection.accessToken,
      { after, before, page, batchSize },
    );
    const listed = listedBatch.activities;
    const activityIds = listed.map((activity) => activity.id);
    const existing = await existingActivityIds(
      serviceClient,
      userId,
      activityIds,
    );
    const result = emptySyncResult();
    const activities: ReturnType<typeof importedActivityPayload>[] = [];
    const syncedAt = new Date().toISOString();

    for (const listedActivity of listed) {
      if (shouldSkipExistingStravaBackfillActivity(
        historyBackfill,
        existing,
        listedActivity.id,
      )) {
        result.skipped += 1;
        continue;
      }
      try {
        const bundle = await fetchStravaActivityBundle(
          connection.accessToken,
          listedActivity.id,
        );
        const imported = buildStravaActivityRow(
          userId,
          connection.row.strava_athlete_id,
          bundle,
          thresholds,
          syncedAt,
        );
        const persisted = await upsertStravaActivity(
          serviceClient,
          imported,
        );
        try {
          await activityMatcher.matchStravaRow(
            persisted as StravaAutoMatchRow,
          );
        } catch (matchError) {
          console.error("[strava.sync] Automatic session matching failed", {
            activityId: imported.activityId,
            error: matchError instanceof Error
              ? matchError.message.slice(0, 500)
              : "Unknown matching error",
          });
        }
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

    const processedTotal = (cursor?.processed ?? 0) + listed.length;
    const failedTotal = (cursor?.failed ?? 0) + result.failed;
    const hasMore = listedBatch.hasMore;
    const nextCursor: StravaSyncCursor | null = hasMore
      ? {
          version: 1,
          mode: "sync",
          after,
          before,
          page: page + 1,
          batchSize,
          processed: processedTotal,
          failed: failedTotal,
          historyBackfill,
        }
      : null;
    const progress: StravaSyncProgress = {
      mode: "sync",
      batchSize,
      processed: listed.length,
      processedTotal,
      failedTotal,
      total: null,
      hasMore,
      nextCursor,
    };
    const savedConnection = !hasMore && failedTotal === 0
      ? await saveLastSync(
          serviceClient,
          userId,
          syncedAt,
          historyBackfill,
        )
        : await fetchConnection(
          serviceClient,
          userId,
        );
    if (!savedConnection || savedConnection.status === "revoked") {
      throw new StravaHttpError(
        409,
        "Strava was disconnected while syncing.",
        "STRAVA_NOT_CONNECTED",
      );
    }
    return { result, activities, progress, savedConnection };
}

async function handleSync(request: Request) {
  const configuration = loadStravaConfiguration();
  if ("error" in configuration) return jsonResponse({ error: configuration.error }, 503);

  try {
    const authentication = await authenticateStravaRequest(request, configuration);
    const body = parseSyncRequest(await optionalSyncBody(request));
    const thresholds = await athleteThresholds(
      authentication.serviceClient,
      authentication.user.id,
    );

    if (body.mode === "reanalyze") {
      const reanalysis = await reanalyzeStoredActivities(
        authentication.serviceClient,
        authentication.user.id,
        thresholds,
        body.cursor as Extract<StravaSyncCursor, { mode: "reanalyze" }> | null,
        body.maxActivities,
      );
      const storedConnection = await fetchConnection(
        authentication.serviceClient,
        authentication.user.id,
      );
      return jsonResponse({
        sync: reanalysis.result,
        activities: reanalysis.activities,
        progress: reanalysis.progress,
        connection: storedConnection ? connectionPayload(storedConnection) : null,
      });
    }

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
    const imported = await importStravaBatch(
      authentication.serviceClient,
      authentication.user.id,
      createServerActivityAutoMatcher(
        authentication.serviceClient,
        authentication.user.id,
      ),
      connection,
      thresholds,
      body.cursor as Extract<StravaSyncCursor, { mode: "sync" }> | null,
      body.after,
      body.maxActivities,
    );
    return jsonResponse({
      sync: imported.result,
      activities: imported.activities,
      progress: imported.progress,
      connection: connectionPayload(imported.savedConnection),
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
