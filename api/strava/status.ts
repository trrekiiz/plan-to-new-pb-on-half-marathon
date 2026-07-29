import {
  authenticateStravaRequest,
  jsonResponse,
  loadStravaConfiguration,
  responseForError,
} from "../_lib/strava.js";

function firstRow(value: unknown) {
  if (Array.isArray(value)) {
    const row = value[0];
    return row && typeof row === "object" && !Array.isArray(row)
      ? row as Record<string, unknown>
      : null;
  }
  return value && typeof value === "object"
    ? value as Record<string, unknown>
    : null;
}

function stringArray(value: unknown) {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

async function handleStatus(request: Request) {
  const configuration = loadStravaConfiguration();
  if ("error" in configuration) return jsonResponse({ error: configuration.error }, 503);

  try {
    const authentication = await authenticateStravaRequest(request, configuration);
    const { data, error } = await authentication.userClient.rpc("get_strava_connection_status");
    if (error) throw error;
    const row = firstRow(data);
    if (!row || row.status === "disconnected" || row.strava_athlete_id === null) {
      return jsonResponse({ connection: null });
    }

    return jsonResponse({
      connection: {
        status: String(row.status),
        athleteId: String(row.strava_athlete_id),
        athleteName: String(row.athlete_name || "Strava athlete"),
        profileImageUrl: row.profile_image_url ? String(row.profile_image_url) : null,
        scope: stringArray(row.granted_scopes),
        connectedAt: row.connected_at ? String(row.connected_at) : null,
        lastSyncedAt: row.last_synced_at ? String(row.last_synced_at) : null,
        historyBackfilledAt: row.history_backfilled_at
          ? String(row.history_backfilled_at)
          : null,
        automaticSync: row.automatic_sync !== false,
      },
    });
  } catch (error) {
    return responseForError(error);
  }
}

export default {
  async fetch(request: Request) {
    if (request.method !== "GET") {
      return jsonResponse({ error: "Method not allowed." }, 405, { Allow: "GET" });
    }
    return handleStatus(request);
  },
};
