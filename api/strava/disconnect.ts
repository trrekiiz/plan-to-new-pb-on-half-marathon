import {
  authenticateStravaRequest,
  decryptStravaConnection,
  fetchConnection,
  jsonResponse,
  loadStravaConfiguration,
  responseForError,
  revokeStravaToken,
} from "../_lib/strava.js";

async function handleDisconnect(request: Request) {
  const configuration = loadStravaConfiguration();
  if ("error" in configuration) return jsonResponse({ error: configuration.error }, 503);

  try {
    const authentication = await authenticateStravaRequest(request, configuration);
    const row = await fetchConnection(
      authentication.serviceClient,
      authentication.user.id,
    );
    if (!row || row.status === "revoked") {
      return jsonResponse({ disconnected: true });
    }

    const connection = decryptStravaConnection(
      row,
      configuration.tokenEncryptionKey,
    );
    await revokeStravaToken(configuration, connection.refreshToken, "refresh_token");

    const revokedAt = new Date().toISOString();
    const { error } = await authentication.serviceClient
      .from("strava_connections")
      .update({
        status: "revoked",
        access_token_ciphertext: null,
        refresh_token_ciphertext: null,
        token_expires_at: null,
        automatic_sync: false,
        revoked_at: revokedAt,
      })
      .eq("user_id", authentication.user.id)
      .neq("status", "revoked");
    if (error) throw error;

    return jsonResponse({ disconnected: true });
  } catch (error) {
    return responseForError(error);
  }
}

export default {
  async fetch(request: Request) {
    if (request.method !== "POST") {
      return jsonResponse({ error: "Method not allowed." }, 405, { Allow: "POST" });
    }
    return handleDisconnect(request);
  },
};
