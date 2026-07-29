import {
  authenticateStravaRequest,
  jsonResponse,
  loadStravaConfiguration,
  newOAuthState,
  newOAuthStateId,
  oauthCallbackUrl,
  oauthStateExpiresAt,
  responseForError,
  safeInternalReturnPath,
  stravaAuthorizeUrl,
} from "../_lib/strava.js";

type ConnectBody = {
  redirectPath?: unknown;
};

async function optionalConnectBody(request: Request): Promise<ConnectBody> {
  const text = await request.text();
  if (!text.trim()) return {};
  const contentType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    throw new Error("Expected an application/json request body.");
  }
  try {
    const value = JSON.parse(text) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Expected a JSON object.");
    }
    return value as ConnectBody;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Expected")) throw error;
    throw new Error("Request body is not valid JSON.");
  }
}

async function handleConnect(request: Request) {
  const configuration = loadStravaConfiguration();
  if ("error" in configuration) return jsonResponse({ error: configuration.error }, 503);

  try {
    const authentication = await authenticateStravaRequest(request, configuration);
    const body = await optionalConnectBody(request);
    const returnPath = safeInternalReturnPath(body.redirectPath, "/");
    const redirectUri = oauthCallbackUrl(request);
    const { state, stateHash } = newOAuthState();
    const expiresAt = oauthStateExpiresAt();
    const { error } = await authentication.serviceClient
      .from("strava_oauth_states")
      .insert({
        id: newOAuthStateId(),
        user_id: authentication.user.id,
        state_hash: stateHash,
        redirect_uri: redirectUri,
        return_path: returnPath,
        expires_at: expiresAt,
      });
    if (error) throw error;

    return jsonResponse({
      authorizeUrl: stravaAuthorizeUrl(configuration, redirectUri, state),
      expiresAt,
    });
  } catch (error) {
    if (
      error instanceof Error
      && (
        error.message === "Expected an application/json request body."
        || error.message === "Expected a JSON object."
        || error.message === "Request body is not valid JSON."
      )
    ) {
      return jsonResponse({ error: error.message }, 400);
    }
    return responseForError(error);
  }
}

export default {
  async fetch(request: Request) {
    if (request.method !== "POST") {
      return jsonResponse({ error: "Method not allowed." }, 405, { Allow: "POST" });
    }
    return handleConnect(request);
  },
};
