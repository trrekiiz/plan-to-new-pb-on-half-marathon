import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import type { ActivitySummary, ActivityThresholds } from "../../src/types/activity";
import {
  finiteNumber,
  parseDate,
} from "./activity-summary.js";
import {
  summarizeStravaActivity,
  type StravaActivityStreams,
  type StravaDetailedActivity,
  type StravaLap,
  type StravaStream,
} from "./strava-activity.js";

const STRAVA_AUTHORIZE_URL = "https://www.strava.com/oauth/authorize";
const STRAVA_TOKEN_URL = "https://www.strava.com/api/v3/oauth/token";
const STRAVA_REVOKE_URL = "https://www.strava.com/oauth/revoke";
const STRAVA_API_URL = "https://www.strava.com/api/v3";
const STRAVA_SCOPES = ["read", "activity:read_all"] as const;
const TOKEN_CIPHER_VERSION = 1;
const TOKEN_IV_BYTES = 12;
const TOKEN_TAG_BYTES = 16;
const OAUTH_STATE_BYTES = 32;
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const STRAVA_REQUEST_TIMEOUT_MS = 20_000;
const STRAVA_REFRESH_WINDOW_SECONDS = 3_600;
const MAX_SOURCE_STREAM_SAMPLES = 1_200;

export const STRAVA_TOKEN_KEY_VERSION = TOKEN_CIPHER_VERSION;
export const STRAVA_SYNC_LOOKBACK_SECONDS = 90 * 24 * 60 * 60;
export const STRAVA_SYNC_OVERLAP_SECONDS = 3 * 24 * 60 * 60;
// A detailed import normally costs one activity request plus one streams
// request. Ten activities therefore keep a single server invocation to a
// conservative ~22 read requests, including the list and continuation probe.
export const STRAVA_SYNC_MAX_ACTIVITIES = 10;
export const STRAVA_SYNC_MAX_BATCHES = 500;

export const STRAVA_RESPONSE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
} as const;

export type StravaServerConfiguration = {
  supabaseUrl: string;
  supabaseAnonKey: string;
  supabaseServiceRoleKey: string;
  clientId: string;
  clientSecret: string;
  tokenEncryptionKey: Buffer;
  webhookVerifyToken: string | null;
  webhookSubscriptionId: number | null;
};

export type StravaAuthenticatedContext = {
  accessToken: string;
  user: User;
  userClient: SupabaseClient;
  serviceClient: SupabaseClient;
};

export type StravaConnectionRow = {
  user_id: string;
  strava_athlete_id: number | string;
  athlete_name?: string | null;
  profile_image_url?: string | null;
  athlete_json?: Record<string, unknown> | null;
  access_token_ciphertext: string | null;
  refresh_token_ciphertext: string | null;
  token_key_version: number | string | null;
  token_expires_at: string | null;
  granted_scopes: string[] | null;
  status: "connected" | "error" | "revoked";
  automatic_sync?: boolean | null;
  connected_at?: string | null;
  last_synced_at?: string | null;
  history_backfilled_at?: string | null;
  revoked_at?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export type StravaTokenResponse = {
  token_type?: string;
  access_token: string;
  refresh_token: string;
  expires_at: number;
  expires_in?: number;
  scope?: string;
  athlete?: Record<string, unknown>;
};

export type DecryptedStravaConnection = {
  row: StravaConnectionRow;
  accessToken: string;
  refreshToken: string;
};

export type StravaSummaryActivity = {
  id: number;
  athlete?: { id?: number | string | null } | null;
  name?: string | null;
  start_date?: string | null;
  [key: string]: unknown;
};

export type StravaDetailedActivityPayload = StravaDetailedActivity & {
  athlete?: { id?: number | string | null } | null;
  start_date_local?: string | null;
  timezone?: string | null;
  kudos_count?: number | null;
  comment_count?: number | null;
  achievement_count?: number | null;
  trainer?: boolean | null;
  commute?: boolean | null;
  manual?: boolean | null;
  private?: boolean | null;
  kilojoules?: number | null;
  laps?: StravaLap[] | null;
  [key: string]: unknown;
};

export type StravaStreamsPayload = StravaActivityStreams & Record<string, unknown>;

export type ImportedStravaActivity = {
  activityId: number;
  summary: ActivitySummary;
  row: Record<string, unknown>;
};

export type StravaWebhookEvent = {
  object_type: "activity" | "athlete";
  object_id: number;
  aspect_type: "create" | "update" | "delete";
  updates: Record<string, unknown>;
  owner_id: number;
  subscription_id: number;
  event_time: number;
};

export type StravaSyncResult = {
  imported: number;
  updated: number;
  deleted: number;
  skipped: number;
  failed: number;
};

export type StravaSyncMode = "sync" | "reanalyze";

export type StravaSyncCursor =
  | {
    version: 1;
    mode: "sync";
    after: number;
    before: number;
    page: number;
    batchSize: number;
    processed: number;
    failed: number;
    historyBackfill: boolean;
  }
  | {
    version: 1;
    mode: "reanalyze";
    offset: number;
    batchSize: number;
    processed: number;
    failed: number;
  };

export type StravaSyncProgress = {
  mode: StravaSyncMode;
  batchSize: number;
  processed: number;
  processedTotal: number;
  failedTotal: number;
  total: number | null;
  hasMore: boolean;
  nextCursor: StravaSyncCursor | null;
};

export type StoredStravaActivity = {
  id: string;
  user_id: string;
  strava_activity_id: number | string;
  strava_athlete_id: number | string;
  source_payload: unknown;
  summary?: unknown;
};

export class StravaHttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, message: string, code = "STRAVA_REQUEST_FAILED") {
    super(message);
    this.name = "StravaHttpError";
    this.status = status;
    this.code = code;
  }
}

export function jsonResponse(body: unknown, status = 200, headers: HeadersInit = {}) {
  return Response.json(body, {
    status,
    headers: { ...STRAVA_RESPONSE_HEADERS, ...Object.fromEntries(new Headers(headers)) },
  });
}

export function safeErrorMessage(error: unknown) {
  const message = error instanceof Error ? error.message : "Unknown Strava integration error";
  return message.replace(/[\r\n\t]+/g, " ").slice(0, 500);
}

export function loadStravaConfiguration(
  options: {
    requireWebhookToken?: boolean;
    requireWebhookSubscriptionId?: boolean;
  } = {},
) {
  const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "").trim();
  const supabaseAnonKey = (process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || "").trim();
  const supabaseServiceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  const clientId = (process.env.STRAVA_CLIENT_ID || "").trim();
  const clientSecret = (process.env.STRAVA_CLIENT_SECRET || "").trim();
  const encryptionKeyValue = (process.env.STRAVA_TOKEN_ENCRYPTION_KEY || "").trim();
  const webhookVerifyToken = (process.env.STRAVA_WEBHOOK_VERIFY_TOKEN || "").trim() || null;
  const webhookSubscriptionValue = (process.env.STRAVA_WEBHOOK_SUBSCRIPTION_ID || "").trim();
  const webhookSubscriptionId = /^[1-9]\d*$/.test(webhookSubscriptionValue)
    ? Number(webhookSubscriptionValue)
    : null;

  if (!supabaseUrl || !supabaseAnonKey || !supabaseServiceRoleKey) {
    return { error: "Supabase server environment variables are not configured." } as const;
  }
  if (!/^[1-9]\d*$/.test(clientId) || !clientSecret) {
    return { error: "Strava OAuth server environment variables are not configured." } as const;
  }

  const tokenEncryptionKey = parseTokenEncryptionKey(encryptionKeyValue);
  if (!tokenEncryptionKey) {
    return { error: "STRAVA_TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key." } as const;
  }
  if (options.requireWebhookToken && !webhookVerifyToken) {
    return { error: "STRAVA_WEBHOOK_VERIFY_TOKEN is not configured." } as const;
  }
  if (
    webhookSubscriptionValue
    && (!Number.isSafeInteger(webhookSubscriptionId) || Number(webhookSubscriptionId) <= 0)
  ) {
    return { error: "STRAVA_WEBHOOK_SUBSCRIPTION_ID must be a positive safe integer." } as const;
  }
  if (options.requireWebhookSubscriptionId && webhookSubscriptionId === null) {
    return { error: "STRAVA_WEBHOOK_SUBSCRIPTION_ID is not configured." } as const;
  }

  return {
    supabaseUrl,
    supabaseAnonKey,
    supabaseServiceRoleKey,
    clientId,
    clientSecret,
    tokenEncryptionKey,
    webhookVerifyToken,
    webhookSubscriptionId,
  } satisfies StravaServerConfiguration;
}

export function loadStravaWebhookVerifyToken() {
  const webhookVerifyToken = (process.env.STRAVA_WEBHOOK_VERIFY_TOKEN || "").trim();
  return webhookVerifyToken
    ? { webhookVerifyToken } as const
    : { error: "STRAVA_WEBHOOK_VERIFY_TOKEN is not configured." } as const;
}

export function createStravaServiceClient(configuration: StravaServerConfiguration) {
  return createClient(configuration.supabaseUrl, configuration.supabaseServiceRoleKey, {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false,
    },
  });
}

export function createStravaUserClient(configuration: StravaServerConfiguration, accessToken: string) {
  return createClient(configuration.supabaseUrl, configuration.supabaseAnonKey, {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false,
    },
    global: {
      headers: { Authorization: `Bearer ${accessToken}` },
    },
  });
}

export function bearerToken(request: Request) {
  const authorization = request.headers.get("authorization")?.trim();
  if (!authorization?.toLowerCase().startsWith("bearer ")) return null;
  return authorization.slice(7).trim() || null;
}

export async function authenticateStravaRequest(
  request: Request,
  configuration: StravaServerConfiguration,
): Promise<StravaAuthenticatedContext> {
  const accessToken = bearerToken(request);
  if (!accessToken) throw new StravaHttpError(401, "Authentication required.", "AUTH_REQUIRED");
  const userClient = createStravaUserClient(configuration, accessToken);
  const { data, error } = await userClient.auth.getUser(accessToken);
  if (error || !data.user) {
    throw new StravaHttpError(401, "Your session is invalid or expired.", "AUTH_INVALID");
  }
  return {
    accessToken,
    user: data.user,
    userClient,
    serviceClient: createStravaServiceClient(configuration),
  };
}

export function responseForError(error: unknown) {
  if (error instanceof StravaHttpError) {
    return jsonResponse({ error: error.message, code: error.code }, error.status);
  }
  console.error("[strava] Unexpected server error", { error: safeErrorMessage(error) });
  return jsonResponse({ error: "Strava integration failed unexpectedly." }, 500);
}

export function parseTokenEncryptionKey(value: string) {
  if (!value || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  try {
    const decoded = Buffer.from(value, "base64");
    return decoded.byteLength === 32 ? decoded : null;
  } catch {
    return null;
  }
}

export function encryptStravaToken(token: string, key: Uint8Array) {
  if (!token) throw new Error("Cannot encrypt an empty Strava token");
  if (key.byteLength !== 32) throw new Error("Strava token key must contain 32 bytes");
  const iv = randomBytes(TOKEN_IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`strava-token:v${TOKEN_CIPHER_VERSION}`, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    `v${TOKEN_CIPHER_VERSION}`,
    iv.toString("base64url"),
    tag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

export function decryptStravaToken(encoded: string, key: Uint8Array) {
  if (key.byteLength !== 32) throw new Error("Strava token key must contain 32 bytes");
  const [version, ivValue, tagValue, ciphertextValue, extra] = encoded.split(".");
  if (
    version !== `v${TOKEN_CIPHER_VERSION}`
    || !ivValue
    || !tagValue
    || !ciphertextValue
    || extra !== undefined
  ) {
    throw new Error("Stored Strava token has an unsupported format");
  }
  const iv = Buffer.from(ivValue, "base64url");
  const tag = Buffer.from(tagValue, "base64url");
  const ciphertext = Buffer.from(ciphertextValue, "base64url");
  if (iv.byteLength !== TOKEN_IV_BYTES || tag.byteLength !== TOKEN_TAG_BYTES || !ciphertext.byteLength) {
    throw new Error("Stored Strava token is malformed");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(Buffer.from(`strava-token:v${TOKEN_CIPHER_VERSION}`, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

export function newOAuthState() {
  const state = randomBytes(OAUTH_STATE_BYTES).toString("base64url");
  return { state, stateHash: hashOAuthState(state) };
}

export function hashOAuthState(state: string) {
  return createHash("sha256").update(state, "utf8").digest("hex");
}

export function safeInternalReturnPath(value: unknown, fallback = "/") {
  if (typeof value !== "string") return fallback;
  const path = value.trim();
  if (
    !path.startsWith("/")
    || path.startsWith("//")
    || path.includes("\\")
    || /[\u0000-\u001f\u007f]/.test(path)
    || path.length > 500
  ) {
    return fallback;
  }
  return path;
}

export function oauthCallbackUrl(request: Request) {
  const requestUrl = new URL(request.url);
  const localDevelopment = requestUrl.hostname === "localhost" || requestUrl.hostname === "127.0.0.1";
  if (requestUrl.protocol !== "https:" && !(localDevelopment && requestUrl.protocol === "http:")) {
    throw new StravaHttpError(400, "Strava callback origin must use HTTPS.", "STRAVA_ORIGIN_INVALID");
  }
  return new URL("/api/strava/callback", requestUrl.origin).toString();
}

export function stravaAuthorizeUrl(
  configuration: StravaServerConfiguration,
  redirectUri: string,
  state: string,
) {
  const url = new URL(STRAVA_AUTHORIZE_URL);
  url.searchParams.set("client_id", configuration.clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  // This app may already have Strava's default `read` grant from its API
  // dashboard token. Force the consent screen so a reconnect can actually add
  // `activity:read_all` instead of silently reusing the narrower grant.
  url.searchParams.set("approval_prompt", "force");
  url.searchParams.set("scope", STRAVA_SCOPES.join(","));
  url.searchParams.set("state", state);
  return url.toString();
}

export function redirectWithStravaResult(request: Request, returnPath: string, result: "connected" | "denied" | "error") {
  const origin = new URL(request.url).origin;
  const destination = new URL(safeInternalReturnPath(returnPath), origin);
  destination.searchParams.set("strava", result);
  return new Response(null, {
    status: 303,
    headers: {
      ...STRAVA_RESPONSE_HEADERS,
      Location: destination.toString(),
    },
  });
}

export function normalizeStravaScopes(value: unknown) {
  const entries = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/[\s,]+/)
      : [];
  return [...new Set(entries.map((entry) => String(entry).trim()).filter(Boolean))].sort();
}

export function hasRequiredStravaScopes(scopes: readonly string[]) {
  return STRAVA_SCOPES.every((scope) => scopes.includes(scope));
}

export async function exchangeStravaAuthorizationCode(
  configuration: StravaServerConfiguration,
  code: string,
) {
  return requestStravaToken(configuration, {
    client_id: configuration.clientId,
    client_secret: configuration.clientSecret,
    code,
    grant_type: "authorization_code",
  });
}

export async function refreshStravaTokens(
  configuration: StravaServerConfiguration,
  refreshToken: string,
) {
  return requestStravaToken(configuration, {
    client_id: configuration.clientId,
    client_secret: configuration.clientSecret,
    refresh_token: refreshToken,
    grant_type: "refresh_token",
  });
}

async function requestStravaToken(
  _configuration: StravaServerConfiguration,
  values: Record<string, string>,
) {
  const response = await fetch(STRAVA_TOKEN_URL, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(values),
    signal: AbortSignal.timeout(STRAVA_REQUEST_TIMEOUT_MS),
  });
  const payload = await responseJson(response);
  if (!response.ok) {
    throw new StravaHttpError(
      response.status === 429 ? 429 : 502,
      stravaFaultMessage(payload, "Strava rejected the OAuth token request."),
      "STRAVA_TOKEN_REQUEST_FAILED",
    );
  }
  return validateTokenResponse(payload);
}

export async function revokeStravaToken(
  configuration: StravaServerConfiguration,
  token: string,
  tokenType: "access_token" | "refresh_token" = "refresh_token",
) {
  const credentials = Buffer.from(`${configuration.clientId}:${configuration.clientSecret}`, "utf8").toString("base64");
  const response = await fetch(STRAVA_REVOKE_URL, {
    method: "POST",
    headers: {
      Accept: "application/json",
      Authorization: `Basic ${credentials}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ token, token_type_hint: tokenType }),
    signal: AbortSignal.timeout(STRAVA_REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    const payload = await responseJson(response);
    throw new StravaHttpError(
      response.status === 429 ? 429 : 502,
      stravaFaultMessage(payload, "Strava rejected the disconnect request."),
      "STRAVA_REVOKE_FAILED",
    );
  }
}

function validateTokenResponse(value: unknown): StravaTokenResponse {
  const row = objectValue(value);
  const accessToken = stringValue(row.access_token);
  const refreshToken = stringValue(row.refresh_token);
  const expiresAt = integerValue(row.expires_at);
  if (!accessToken || !refreshToken || expiresAt === null || expiresAt <= 0) {
    throw new StravaHttpError(502, "Strava returned an incomplete token response.", "STRAVA_TOKEN_INVALID");
  }
  return {
    token_type: stringValue(row.token_type) ?? undefined,
    access_token: accessToken,
    refresh_token: refreshToken,
    expires_at: expiresAt,
    expires_in: integerValue(row.expires_in) ?? undefined,
    scope: stringValue(row.scope) ?? undefined,
    athlete: objectOrNull(row.athlete) ?? undefined,
  };
}

export async function fetchConnection(
  serviceClient: SupabaseClient,
  userId: string,
): Promise<StravaConnectionRow | null> {
  const { data, error } = await serviceClient
    .from("strava_connections")
    .select("*")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return data ? data as StravaConnectionRow : null;
}

export async function freshStravaConnection(
  serviceClient: SupabaseClient,
  userId: string,
  configuration: StravaServerConfiguration,
) {
  const row = await fetchConnection(serviceClient, userId);
  if (!row || row.status === "revoked") {
    throw new StravaHttpError(409, "Strava is not connected.", "STRAVA_NOT_CONNECTED");
  }
  const current = decryptStravaConnection(row, configuration.tokenEncryptionKey);
  const expiresAt = Date.parse(row.token_expires_at || "") / 1000;
  if (Number.isFinite(expiresAt) && expiresAt > Date.now() / 1000 + STRAVA_REFRESH_WINDOW_SECONDS) {
    return current;
  }

  let refreshed: StravaTokenResponse;
  try {
    refreshed = await refreshStravaTokens(configuration, current.refreshToken);
  } catch (error) {
    // A concurrent request may already have rotated the one-time refresh token.
    const latest = await fetchConnection(serviceClient, userId);
    if (latest && latest.updated_at !== row.updated_at && latest.status !== "revoked") {
      const latestExpiry = Date.parse(latest.token_expires_at || "") / 1000;
      if (Number.isFinite(latestExpiry) && latestExpiry > Date.now() / 1000 + 60) {
        return decryptStravaConnection(latest, configuration.tokenEncryptionKey);
      }
    }
    throw error;
  }

  const nextScopes = normalizeStravaScopes(refreshed.scope);
  const update = {
    access_token_ciphertext: encryptStravaToken(refreshed.access_token, configuration.tokenEncryptionKey),
    refresh_token_ciphertext: encryptStravaToken(refreshed.refresh_token, configuration.tokenEncryptionKey),
    token_key_version: TOKEN_CIPHER_VERSION,
    token_expires_at: new Date(refreshed.expires_at * 1000).toISOString(),
    granted_scopes: nextScopes.length ? nextScopes : row.granted_scopes ?? [],
    status: "connected",
    revoked_at: null,
  };

  let query = serviceClient
    .from("strava_connections")
    .update(update)
    .eq("user_id", userId);
  if (row.updated_at) query = query.eq("updated_at", row.updated_at);
  const { data: savedRows, error } = await query.select("*");
  if (error) throw error;
  const saved = (savedRows?.[0] as StravaConnectionRow | undefined) ?? await fetchConnection(serviceClient, userId);
  if (!saved || saved.status === "revoked") {
    throw new StravaHttpError(409, "Strava was disconnected while refreshing its token.", "STRAVA_NOT_CONNECTED");
  }
  return decryptStravaConnection(saved, configuration.tokenEncryptionKey);
}

export function decryptStravaConnection(row: StravaConnectionRow, key: Uint8Array): DecryptedStravaConnection {
  if (
    Number(row.token_key_version) !== TOKEN_CIPHER_VERSION
    || !row.access_token_ciphertext
    || !row.refresh_token_ciphertext
  ) {
    throw new StravaHttpError(500, "Stored Strava credentials are unavailable.", "STRAVA_TOKEN_UNAVAILABLE");
  }
  try {
    return {
      row,
      accessToken: decryptStravaToken(row.access_token_ciphertext, key),
      refreshToken: decryptStravaToken(row.refresh_token_ciphertext, key),
    };
  } catch {
    throw new StravaHttpError(500, "Stored Strava credentials could not be decrypted.", "STRAVA_TOKEN_DECRYPT_FAILED");
  }
}

export async function stravaApiJson<T>(
  path: string,
  accessToken: string,
  query: Record<string, string | number | boolean | undefined> = {},
): Promise<T> {
  if (!path.startsWith("/") || path.startsWith("//")) throw new Error("Invalid Strava API path");
  const url = new URL(`${STRAVA_API_URL}${path}`);
  Object.entries(query).forEach(([key, value]) => {
    if (value !== undefined) url.searchParams.set(key, String(value));
  });
  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    signal: AbortSignal.timeout(STRAVA_REQUEST_TIMEOUT_MS),
  });
  const payload = await responseJson(response);
  if (!response.ok) {
    const status = response.status === 401 ? 401 : response.status === 429 ? 429 : 502;
    throw new StravaHttpError(
      status,
      stravaFaultMessage(payload, `Strava API request failed (${response.status}).`),
      response.status === 429 ? "STRAVA_RATE_LIMITED" : "STRAVA_API_FAILED",
    );
  }
  return payload as T;
}

export async function listStravaActivityBatch(
  accessToken: string,
  options: {
    after: number;
    before: number;
    page: number;
    batchSize: number;
  },
) {
  const batchSize = Math.max(
    1,
    Math.min(STRAVA_SYNC_MAX_ACTIVITIES, Math.trunc(options.batchSize)),
  );
  const after = Math.max(0, Math.trunc(options.after));
  const before = Math.max(after + 1, Math.trunc(options.before));
  const page = Math.max(
    1,
    Math.min(STRAVA_SYNC_MAX_BATCHES, Math.trunc(options.page)),
  );
  const query = {
    after,
    before,
    per_page: batchSize,
  };
  const payload = await stravaApiJson<unknown>("/athlete/activities", accessToken, {
    ...query,
    page,
  });
  if (!Array.isArray(payload)) {
    throw new StravaHttpError(502, "Strava returned an invalid activity list.", "STRAVA_ACTIVITY_LIST_INVALID");
  }
  const activities = payload
    .map(parseSummaryActivity)
    .filter((item): item is StravaSummaryActivity => item !== null);
  if (activities.length !== payload.length) {
    throw new StravaHttpError(502, "Strava returned an invalid activity list.", "STRAVA_ACTIVITY_LIST_INVALID");
  }

  // A full page is ambiguous: it may be exactly the last page. Probe the next
  // page so `hasMore` never claims completion early or asks the client to make
  // a known-empty continuation request.
  let hasMore = false;
  if (payload.length === batchSize) {
    if (page >= STRAVA_SYNC_MAX_BATCHES) {
      throw new StravaHttpError(
        409,
        "The Strava sync window exceeds the bounded history limit.",
        "STRAVA_SYNC_WINDOW_TOO_LARGE",
      );
    }
    const nextPayload = await stravaApiJson<unknown>("/athlete/activities", accessToken, {
      ...query,
      page: page + 1,
    });
    if (!Array.isArray(nextPayload)) {
      throw new StravaHttpError(502, "Strava returned an invalid activity list.", "STRAVA_ACTIVITY_LIST_INVALID");
    }
    hasMore = nextPayload.length > 0;
  }

  return {
    activities,
    hasMore,
    page,
    batchSize,
  };
}

export async function fetchStravaActivityBundle(accessToken: string, activityId: number) {
  const detail = await stravaApiJson<unknown>(`/activities/${activityId}`, accessToken, {
    include_all_efforts: false,
  });
  const activity = parseDetailedActivity(detail, activityId);

  let streams: StravaStreamsPayload = {};
  let streamError: string | null = null;
  try {
    const streamPayload = await stravaApiJson<unknown>(`/activities/${activityId}/streams`, accessToken, {
      keys: "time,distance,heartrate,watts,cadence,altitude,velocity_smooth,moving",
      key_by_type: true,
    });
    streams = parseStreams(streamPayload);
  } catch (error) {
    if (error instanceof StravaHttpError && (error.status === 401 || error.status === 429)) throw error;
    streamError = safeErrorMessage(error);
  }

  return {
    activity,
    streams,
    laps: Array.isArray(activity.laps) ? activity.laps : [],
    streamError,
  };
}

export async function athleteThresholds(
  serviceClient: SupabaseClient,
  userId: string,
): Promise<ActivityThresholds> {
  const { data, error } = await serviceClient
    .from("athlete_profiles")
    .select("hr_max,lt_hr,lt_power,vt1_hr")
    .eq("user_id", userId)
    .single();
  if (error || !data) throw error || new Error("Athlete profile not found");
  const hrMax = finiteNumber(data.hr_max);
  const ltHr = finiteNumber(data.lt_hr);
  const ltPower = finiteNumber(data.lt_power);
  const vt1Hr = finiteNumber(data.vt1_hr);
  if (hrMax === null || ltHr === null || ltPower === null) {
    throw new StravaHttpError(409, "Athlete thresholds are incomplete.", "ATHLETE_THRESHOLDS_INCOMPLETE");
  }
  return { hrMax, ltHr, ltPower, vt1Hr };
}

export function buildStravaActivityRow(
  userId: string,
  athleteId: number | string,
  bundle: Awaited<ReturnType<typeof fetchStravaActivityBundle>>,
  thresholds: ActivityThresholds,
  syncedAt = new Date().toISOString(),
): ImportedStravaActivity {
  const { activity, streams, laps, streamError } = bundle;
  const activityId = safePositiveInteger(activity.id, "Strava activity id");
  const activityAthleteId = activity.athlete?.id;
  if (
    activityAthleteId !== null
    && activityAthleteId !== undefined
    && String(activityAthleteId) !== String(athleteId)
  ) {
    throw new StravaHttpError(403, "Strava activity does not belong to the connected athlete.", "STRAVA_ACTIVITY_OWNER_MISMATCH");
  }
  const summary = summarizeStravaActivity(activity, streams, laps, thresholds);
  if (streamError) {
    summary.warnings = [...summary.warnings, `Strava stream request failed: ${streamError}`].slice(0, 10);
  }
  const activityDate = summary.activityDate;
  return {
    activityId,
    summary,
    row: {
      user_id: userId,
      strava_activity_id: activityId,
      strava_athlete_id: safePositiveInteger(athleteId, "Strava athlete id"),
      name: cleanText(activity.name, 255) ?? `Strava activity ${activityId}`,
      sport_type: cleanText(activity.sport_type ?? activity.type, 100) ?? "unknown",
      start_date: summary.startTime,
      start_date_local: localDateTimeOrNull(activity.start_date_local),
      timezone: cleanText(activity.timezone, 120),
      activity_date: localActivityDate(activity.start_date_local) ?? activityDate,
      moving_time_seconds: integerOrNull(activity.moving_time),
      elapsed_time_seconds: integerOrNull(activity.elapsed_time),
      distance_meters: finiteNumber(activity.distance),
      total_elevation_gain_meters: finiteNumber(activity.total_elevation_gain),
      average_heart_rate: finiteNumber(activity.average_heartrate),
      maximum_heart_rate: finiteNumber(activity.max_heartrate),
      average_watts: finiteNumber(activity.average_watts),
      maximum_watts: finiteNumber(activity.max_watts),
      kilojoules: finiteNumber(activity.kilojoules),
      trainer: booleanValue(activity.trainer),
      commute: booleanValue(activity.commute),
      manual: booleanValue(activity.manual),
      private: booleanValue(activity.private),
      summary,
      source_payload: {
        activity: compactActivityPayload(activity),
        streams: compactStreams(streams),
        streamError,
      },
      source_updated_at: syncedAt,
      last_synced_at: syncedAt,
      deleted_at: null,
    },
  };
}

export async function upsertStravaActivity(
  serviceClient: SupabaseClient,
  imported: ImportedStravaActivity,
) {
  const { data, error } = await serviceClient
    .from("strava_activities")
    .upsert(imported.row, { onConflict: "strava_activity_id" })
    .select("id,user_id,strava_activity_id,activity_date,name,summary,planned_session_id,auto_match_dismissed_at,deleted_at")
    .single();
  if (error) throw error;
  return data;
}

export function shouldSkipExistingStravaBackfillActivity(
  historyBackfill: boolean,
  existingActivityIds: ReadonlySet<string>,
  activityId: number | string,
) {
  return historyBackfill && existingActivityIds.has(String(activityId));
}

export function reanalyzeStoredStravaActivity(
  stored: StoredStravaActivity,
  thresholds: ActivityThresholds,
) {
  const activityId = safePositiveInteger(stored.strava_activity_id, "Strava activity id");
  const payload = objectValue(stored.source_payload);
  const activity = parseDetailedActivity(payload.activity, activityId);
  const streams = parseStreams(payload.streams);
  const laps = Array.isArray(activity.laps)
    ? activity.laps.filter(
        (lap): lap is StravaLap =>
          Boolean(lap) && typeof lap === "object" && !Array.isArray(lap),
      )
    : [];
  const summary = summarizeStravaActivity(activity, streams, laps, thresholds);
  const previousSummary = objectValue(stored.summary);
  const previousSourceHash = stringValue(previousSummary.sourceSha256);
  if (previousSourceHash && /^[0-9a-f]{64}$/.test(previousSourceHash)) {
    // Reanalysis uses the compact source snapshot. Preserve the hash of the
    // original full Strava payload so a threshold-only change is not mistaken
    // for a new source activity.
    summary.sourceSha256 = previousSourceHash;
  }
  const streamError = cleanText(payload.streamError, 500);
  if (streamError) {
    summary.warnings = [
      ...summary.warnings,
      `Strava stream request failed: ${streamError}`,
    ].slice(0, 10);
  }
  return summary;
}

export function defaultStravaSyncAfter(
  lastSyncedAt: string | null | undefined,
  nowSeconds = Date.now() / 1000,
  historyBackfilledAt?: string | null,
) {
  const firstSync = Math.floor(nowSeconds - STRAVA_SYNC_LOOKBACK_SECONDS);
  if (!historyBackfilledAt || !lastSyncedAt) return firstSync;
  const parsed = Date.parse(lastSyncedAt) / 1000;
  return Number.isFinite(parsed)
    ? Math.max(firstSync, Math.floor(parsed - STRAVA_SYNC_OVERLAP_SECONDS))
    : firstSync;
}

export function parseSyncRequest(value: unknown) {
  const row = objectValue(value);
  const requestedMode = row.mode;
  if (
    requestedMode !== undefined
    && requestedMode !== "sync"
    && requestedMode !== "reanalyze"
  ) {
    throw new StravaHttpError(400, "Strava sync mode is invalid.", "REQUEST_INVALID");
  }
  const mode: StravaSyncMode = requestedMode === "reanalyze" ? "reanalyze" : "sync";
  const requestedAfter = integerValue(row.after);
  const requestedMaximum = integerValue(row.maxActivities);
  const requestedBatchSize = requestedMaximum === null
    ? STRAVA_SYNC_MAX_ACTIVITIES
    : Math.max(1, Math.min(STRAVA_SYNC_MAX_ACTIVITIES, requestedMaximum));
  const cursor = parseSyncCursor(row.cursor, mode);
  return {
    mode,
    after: requestedAfter !== null && requestedAfter >= 0 ? requestedAfter : null,
    maxActivities: cursor?.batchSize ?? requestedBatchSize,
    cursor,
  };
}

function parseSyncCursor(value: unknown, expectedMode: StravaSyncMode): StravaSyncCursor | null {
  if (value === null || value === undefined) return null;
  const row = objectValue(value);
  if (row.version !== 1 || row.mode !== expectedMode) {
    throw new StravaHttpError(400, "Strava sync cursor is invalid.", "REQUEST_INVALID");
  }
  const batchSize = integerValue(row.batchSize);
  const processed = integerValue(row.processed);
  const failed = integerValue(row.failed);
  if (
    batchSize === null
    || batchSize < 1
    || batchSize > STRAVA_SYNC_MAX_ACTIVITIES
    || processed === null
    || processed < 0
    || failed === null
    || failed < 0
    || failed > processed
  ) {
    throw new StravaHttpError(400, "Strava sync cursor is invalid.", "REQUEST_INVALID");
  }
  if (expectedMode === "sync") {
    const after = integerValue(row.after);
    const before = integerValue(row.before);
    const page = integerValue(row.page);
    const historyBackfill = row.historyBackfill;
    if (
      after === null
      || after < 0
      || before === null
      || before <= after
      || page === null
      || page < 1
      || page > STRAVA_SYNC_MAX_BATCHES
      || processed !== (page - 1) * batchSize
      || processed > STRAVA_SYNC_MAX_BATCHES * batchSize
      || typeof historyBackfill !== "boolean"
    ) {
      throw new StravaHttpError(400, "Strava sync cursor is invalid.", "REQUEST_INVALID");
    }
    return {
      version: 1,
      mode: "sync",
      after,
      before,
      page,
      batchSize,
      processed,
      failed,
      historyBackfill,
    };
  }

  const offset = integerValue(row.offset);
  if (
    offset === null
    || offset < 0
    || offset !== processed
    || offset > STRAVA_SYNC_MAX_BATCHES * batchSize
  ) {
    throw new StravaHttpError(400, "Strava sync cursor is invalid.", "REQUEST_INVALID");
  }
  return {
    version: 1,
    mode: "reanalyze",
    offset,
    batchSize,
    processed,
    failed,
  };
}

export function parseWebhookEvent(value: unknown): StravaWebhookEvent {
  const row = objectValue(value);
  const objectType = row.object_type;
  const aspectType = row.aspect_type;
  const objectId = safePositiveInteger(row.object_id, "Webhook object_id");
  const ownerId = safePositiveInteger(row.owner_id, "Webhook owner_id");
  const subscriptionId = safePositiveInteger(row.subscription_id, "Webhook subscription_id");
  const eventTime = safePositiveInteger(row.event_time, "Webhook event_time");
  if (objectType !== "activity" && objectType !== "athlete") {
    throw new StravaHttpError(400, "Webhook object_type is invalid.", "WEBHOOK_INVALID");
  }
  if (aspectType !== "create" && aspectType !== "update" && aspectType !== "delete") {
    throw new StravaHttpError(400, "Webhook aspect_type is invalid.", "WEBHOOK_INVALID");
  }
  return {
    object_type: objectType,
    object_id: objectId,
    aspect_type: aspectType,
    updates: objectOrNull(row.updates) ?? {},
    owner_id: ownerId,
    subscription_id: subscriptionId,
    event_time: eventTime,
  };
}

export function webhookEventKey(event: StravaWebhookEvent) {
  return [
    event.subscription_id,
    event.object_type,
    event.object_id,
    event.aspect_type,
    event.event_time,
  ].join(":");
}

export function hasExpectedWebhookSubscription(
  event: Pick<StravaWebhookEvent, "subscription_id">,
  configuredSubscriptionId: number | null,
) {
  return configuredSubscriptionId !== null
    && event.subscription_id === configuredSubscriptionId;
}

export function safeSecretEquals(left: string, right: string) {
  const leftHash = createHash("sha256").update(left).digest();
  const rightHash = createHash("sha256").update(right).digest();
  return timingSafeEqual(leftHash, rightHash);
}

function parseSummaryActivity(value: unknown): StravaSummaryActivity | null {
  const row = objectValue(value);
  const id = integerValue(row.id);
  if (id === null || id <= 0 || !Number.isSafeInteger(id)) return null;
  return { ...row, id } as StravaSummaryActivity;
}

function parseDetailedActivity(value: unknown, expectedId: number): StravaDetailedActivityPayload {
  const row = objectValue(value);
  const id = safePositiveInteger(row.id, "Strava activity id");
  if (id !== expectedId) {
    throw new StravaHttpError(502, "Strava returned the wrong activity.", "STRAVA_ACTIVITY_INVALID");
  }
  const startDate = stringValue(row.start_date);
  if (!startDate || !parseDate(startDate)) {
    throw new StravaHttpError(502, "Strava activity has an invalid start date.", "STRAVA_ACTIVITY_INVALID");
  }
  return { ...row, id, start_date: startDate } as StravaDetailedActivityPayload;
}

function parseStreams(value: unknown): StravaStreamsPayload {
  const row = objectValue(value);
  const result: StravaStreamsPayload = {};
  const keys = ["time", "distance", "heartrate", "watts", "cadence", "altitude", "velocity_smooth", "moving"] as const;
  keys.forEach((key) => {
    const stream = objectOrNull(row[key]);
    if (!stream || !Array.isArray(stream.data)) return;
    result[key] = {
      data: stream.data,
      original_size: integerValue(stream.original_size) ?? undefined,
      resolution: stringValue(stream.resolution) ?? undefined,
      series_type: stringValue(stream.series_type) ?? undefined,
    } as never;
  });
  return result;
}

function compactStreams(streams: StravaStreamsPayload) {
  const result: Record<string, unknown> = {};
  Object.entries(streams).forEach(([key, raw]) => {
    const stream = objectOrNull(raw);
    if (!stream || !Array.isArray(stream.data)) return;
    const data = stream.data;
    const indices = sampleIndices(data.length, MAX_SOURCE_STREAM_SAMPLES);
    result[key] = {
      original_size: integerValue(stream.original_size) ?? data.length,
      resolution: stringValue(stream.resolution),
      series_type: stringValue(stream.series_type),
      sample_indices: indices,
      data: indices.map((index) => data[index]),
    };
  });
  return result;
}

function compactActivityPayload(activity: StravaDetailedActivityPayload) {
  const allowed = [
    "id",
    "name",
    "type",
    "sport_type",
    "start_date",
    "start_date_local",
    "timezone",
    "distance",
    "moving_time",
    "elapsed_time",
    "total_elevation_gain",
    "average_heartrate",
    "max_heartrate",
    "average_watts",
    "max_watts",
    "weighted_average_watts",
    "average_cadence",
    "kilojoules",
    "calories",
    "trainer",
    "commute",
    "manual",
    "private",
    "device_name",
    "laps",
  ];
  return Object.fromEntries(allowed.filter((key) => activity[key] !== undefined).map((key) => [key, activity[key]]));
}

function sampleIndices(length: number, maximum: number) {
  if (length <= 0) return [] as number[];
  if (length <= maximum) return Array.from({ length }, (_, index) => index);
  return Array.from(
    new Set(Array.from({ length: maximum }, (_, index) => Math.round(index * (length - 1) / (maximum - 1)))),
  );
}

async function responseJson(response: Response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { message: text.slice(0, 300) };
  }
}

function stravaFaultMessage(value: unknown, fallback: string) {
  const row = objectValue(value);
  return cleanText(row.message, 300) ?? fallback;
}

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function objectOrNull(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function stringValue(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function integerValue(value: unknown) {
  const parsed = finiteNumber(value);
  return parsed !== null && Number.isSafeInteger(parsed) ? parsed : null;
}

function integerOrNull(value: unknown) {
  const parsed = integerValue(value);
  return parsed !== null && parsed >= 0 ? parsed : null;
}

function safePositiveInteger(value: unknown, label: string) {
  const parsed = integerValue(value);
  if (parsed === null || parsed <= 0) {
    throw new StravaHttpError(400, `${label} is invalid.`, "STRAVA_IDENTIFIER_INVALID");
  }
  return parsed;
}

function booleanValue(value: unknown) {
  return typeof value === "boolean" ? value : false;
}

function localDateTimeOrNull(value: unknown) {
  if (typeof value !== "string") return null;
  const match = value.trim().match(
    /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?)(?:Z|[+-]\d{2}:?\d{2})?$/,
  );
  return match ? `${match[1]}T${match[2]}` : null;
}

function localActivityDate(value: unknown) {
  const localDateTime = localDateTimeOrNull(value);
  return localDateTime?.slice(0, 10) ?? null;
}

function cleanText(value: unknown, maximum: number) {
  if (value === null || value === undefined) return null;
  const text = String(value).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, maximum) : null;
}

export function oauthStateExpiresAt(now = Date.now()) {
  return new Date(now + OAUTH_STATE_TTL_MS).toISOString();
}

export function newOAuthStateId() {
  return randomUUID();
}
