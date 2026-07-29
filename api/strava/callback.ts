import {
  STRAVA_TOKEN_KEY_VERSION,
  createStravaServiceClient,
  encryptStravaToken,
  exchangeStravaAuthorizationCode,
  hasRequiredStravaScopes,
  hashOAuthState,
  jsonResponse,
  loadStravaConfiguration,
  normalizeStravaScopes,
  oauthCallbackUrl,
  redirectWithStravaResult,
  responseForError,
  safeErrorMessage,
} from "../_lib/strava.js";

type OAuthStateRow = {
  user_id: string;
  redirect_uri: string;
  return_path: string;
};

function athleteIdentity(value: Record<string, unknown> | undefined) {
  const id = Number(value?.id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new Error("Strava returned an invalid athlete identity.");
  }
  const allowedKeys = [
    "id",
    "username",
    "firstname",
    "lastname",
    "profile",
    "profile_medium",
    "city",
    "state",
    "country",
    "sex",
    "premium",
    "summit",
    "created_at",
    "updated_at",
  ];
  const athlete = Object.fromEntries(
    allowedKeys
      .filter((key) => value?.[key] !== undefined)
      .map((key) => [key, value?.[key]]),
  );
  return { id, athlete };
}

async function consumeOAuthState(
  serviceClient: ReturnType<typeof createStravaServiceClient>,
  state: string,
) {
  const consumedAt = new Date().toISOString();
  const { data, error } = await serviceClient
    .from("strava_oauth_states")
    .update({ consumed_at: consumedAt })
    .eq("state_hash", hashOAuthState(state))
    .is("consumed_at", null)
    .gt("expires_at", consumedAt)
    .select("user_id,redirect_uri,return_path")
    .maybeSingle();
  if (error) throw error;
  return data ? data as OAuthStateRow : null;
}

async function handleCallback(request: Request) {
  const configuration = loadStravaConfiguration();
  if ("error" in configuration) return jsonResponse({ error: configuration.error }, 503);

  const url = new URL(request.url);
  const state = url.searchParams.get("state")?.trim() ?? "";
  if (!/^[A-Za-z0-9_-]{40,100}$/.test(state)) {
    return jsonResponse({ error: "OAuth state is missing or invalid." }, 400);
  }

  const serviceClient = createStravaServiceClient(configuration);
  let stateRow: OAuthStateRow | null = null;
  try {
    stateRow = await consumeOAuthState(serviceClient, state);
    if (!stateRow) {
      return jsonResponse({ error: "OAuth state is expired or was already used." }, 400);
    }
    if (stateRow.redirect_uri !== oauthCallbackUrl(request)) {
      return jsonResponse({ error: "OAuth callback origin does not match the connection request." }, 400);
    }

    const providerError = url.searchParams.get("error");
    if (providerError) {
      return redirectWithStravaResult(
        request,
        stateRow.return_path,
        providerError === "access_denied" ? "denied" : "error",
      );
    }

    const code = url.searchParams.get("code")?.trim() ?? "";
    if (!code || code.length > 500) {
      return redirectWithStravaResult(request, stateRow.return_path, "error");
    }

    const token = await exchangeStravaAuthorizationCode(configuration, code);
    const tokenScopes = normalizeStravaScopes(token.scope);
    const callbackScopes = normalizeStravaScopes(url.searchParams.get("scope"));
    const grantedScopes = tokenScopes.length ? tokenScopes : callbackScopes;
    if (!hasRequiredStravaScopes(grantedScopes)) {
      throw new Error("Strava did not grant read and activity:read_all.");
    }

    const { id: athleteId, athlete } = athleteIdentity(token.athlete);
    const connectedAt = new Date().toISOString();
    const { error } = await serviceClient
      .from("strava_connections")
      .upsert({
        user_id: stateRow.user_id,
        strava_athlete_id: athleteId,
        status: "connected",
        access_token_ciphertext: encryptStravaToken(
          token.access_token,
          configuration.tokenEncryptionKey,
        ),
        refresh_token_ciphertext: encryptStravaToken(
          token.refresh_token,
          configuration.tokenEncryptionKey,
        ),
        token_key_version: STRAVA_TOKEN_KEY_VERSION,
        token_expires_at: new Date(token.expires_at * 1000).toISOString(),
        granted_scopes: grantedScopes,
        athlete_json: athlete,
        automatic_sync: true,
        connected_at: connectedAt,
        last_synced_at: null,
        history_backfilled_at: null,
        revoked_at: null,
      }, { onConflict: "user_id" });
    if (error) throw error;

    return redirectWithStravaResult(request, stateRow.return_path, "connected");
  } catch (error) {
    console.error("[strava.callback] OAuth callback failed", {
      error: safeErrorMessage(error),
    });
    return stateRow
      ? redirectWithStravaResult(request, stateRow.return_path, "error")
      : responseForError(error);
  }
}

export default {
  async fetch(request: Request) {
    if (request.method !== "GET") {
      return jsonResponse({ error: "Method not allowed." }, 405, { Allow: "GET" });
    }
    return handleCallback(request);
  },
};
