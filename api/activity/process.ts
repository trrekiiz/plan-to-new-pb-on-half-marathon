import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { parseActivityFile } from "../_lib/activity-parser.ts";
import { MAX_ACTIVITY_BYTES, finiteNumber } from "../_lib/activity-summary.ts";
import type { ActivityFileType, ActivitySummary, ActivityThresholds } from "../../src/types/activity.ts";

const ACTIVITY_BUCKET = "activity-files";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FILE_TYPES = new Set<ActivityFileType>(["fit", "gpx", "tcx"]);

type JsonBody = {
  fileId?: unknown;
};

type ActivityClaim = {
  id: string;
  storage_path: string;
  file_type: string;
  size_bytes: number | string;
  lease_token: string;
};

const RESPONSE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: RESPONSE_HEADERS });
}

function serverConfiguration() {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "").trim();
  const anonKey = (process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || "").trim();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!url || !anonKey || !serviceRoleKey) {
    return { error: "Supabase server environment variables are not configured." } as const;
  }
  return { url, anonKey, serviceRoleKey } as const;
}

function getBearerToken(request: Request) {
  const authorization = request.headers.get("authorization")?.trim();
  if (!authorization?.toLowerCase().startsWith("bearer ")) return null;
  const token = authorization.slice(7).trim();
  return token || null;
}

function createUserClient(url: string, anonKey: string, accessToken: string) {
  return createClient(url, anonKey, {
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

function createServiceClient(url: string, serviceRoleKey: string) {
  return createClient(url, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false,
    },
  });
}

async function parseRequestBody(request: Request): Promise<JsonBody | null> {
  const contentType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") return null;
  try {
    const body = await request.json();
    return body && typeof body === "object" && !Array.isArray(body) ? body as JsonBody : null;
  } catch {
    return null;
  }
}

async function finishActivity(
  client: SupabaseClient,
  fileId: string,
  leaseToken: string,
  result: { succeeded: boolean; summary?: ActivitySummary; parseError?: string },
) {
  const { data, error } = await client.rpc("finish_activity_file", {
    p_file_id: fileId,
    p_lease_token: leaseToken,
    p_succeeded: result.succeeded,
    p_summary: result.summary ?? null,
    p_parse_error: result.parseError ?? null,
  });
  if (error) throw error;
  return data === true;
}

function claimErrorResponse(error: { message?: string; code?: string }) {
  const marker = `${error.code || ""} ${error.message || ""}`;
  if (marker.includes("ACTIVITY_FILE_NOT_FOUND")) {
    return json({ error: "Activity file not found." }, 404);
  }
  if (marker.includes("ACTIVITY_FILE_BUSY")) {
    return json({ error: "This activity is already being processed." }, 409);
  }
  if (marker.includes("ACTIVITY_FILE_ALREADY_READY") || marker.includes("ACTIVITY_FILE_READY")) {
    return json({ error: "This activity has already been processed." }, 409);
  }
  if (marker.includes("ACTIVITY_FILE_ATTEMPT_LIMIT")) {
    return json({ error: "This activity reached its five-attempt processing limit." }, 429);
  }
  if (marker.includes("ACTIVITY_FILE_INVALID_STATE")) {
    return json({ error: "This activity cannot be processed from its current state." }, 409);
  }
  return json({ error: "Could not start activity processing." }, 500);
}

async function athleteThresholds(client: SupabaseClient, userId: string): Promise<ActivityThresholds> {
  const { data, error } = await client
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
    throw new Error("Athlete thresholds are incomplete");
  }
  return { hrMax, ltHr, ltPower, vt1Hr };
}

async function handlePost(request: Request) {
  const configuration = serverConfiguration();
  if ("error" in configuration) return json({ error: configuration.error }, 503);

  const accessToken = getBearerToken(request);
  if (!accessToken) return json({ error: "Authentication required." }, 401);
  const body = await parseRequestBody(request);
  if (!body) return json({ error: "Expected a valid application/json request body." }, 400);
  const fileId = typeof body.fileId === "string" ? body.fileId.trim() : "";
  if (!UUID_PATTERN.test(fileId)) return json({ error: "A valid fileId is required." }, 400);

  const client = createUserClient(configuration.url, configuration.anonKey, accessToken);
  const serviceClient = createServiceClient(configuration.url, configuration.serviceRoleKey);
  const { data: authData, error: authError } = await client.auth.getUser(accessToken);
  if (authError || !authData.user) return json({ error: "Your session is invalid or expired." }, 401);

  const { data: claimData, error: claimError } = await client
    .rpc("claim_activity_file", { p_file_id: fileId })
    .single();
  if (claimError) return claimErrorResponse(claimError);
  if (!claimData) return json({ error: "Could not claim activity processing." }, 500);

  const claim = claimData as ActivityClaim;
  if (!UUID_PATTERN.test(claim.lease_token)) {
    return json({ error: "Activity processing returned an invalid lease." }, 500);
  }

  try {
    if (!FILE_TYPES.has(claim.file_type as ActivityFileType)) {
      throw new Error("Unsupported activity file type");
    }
    const expectedSize = finiteNumber(claim.size_bytes);
    if (expectedSize === null || expectedSize <= 0 || expectedSize > MAX_ACTIVITY_BYTES) {
      throw new Error("Activity file exceeds the 50 MB limit or has invalid metadata");
    }

    const [thresholds, download] = await Promise.all([
      athleteThresholds(client, authData.user.id),
      client.storage.from(ACTIVITY_BUCKET).download(claim.storage_path),
    ]);
    if (download.error || !download.data) throw download.error || new Error("Activity download returned no data");
    const bytes = new Uint8Array(await download.data.arrayBuffer());
    if (!bytes.byteLength) throw new Error("Activity file is empty");
    if (bytes.byteLength > MAX_ACTIVITY_BYTES) throw new Error("Activity file exceeds the 50 MB limit");
    if (bytes.byteLength !== expectedSize) throw new Error("Activity file size does not match its upload metadata");

    const summary = parseActivityFile(claim.file_type as ActivityFileType, bytes, thresholds);
    const processedAt = new Date().toISOString();
    const finished = await finishActivity(serviceClient, fileId, claim.lease_token, {
      succeeded: true,
      summary,
    });
    if (!finished) {
      return json({ error: "This activity changed state before the parsed summary could be saved." }, 409);
    }
    return json({
      activity: {
        id: fileId,
        status: "ready",
        summary,
        processedAt,
      },
    });
  } catch (error) {
    let finishError: unknown;
    try {
      await finishActivity(serviceClient, fileId, claim.lease_token, {
        succeeded: false,
        parseError: safeErrorMessage(error),
      });
    } catch (failureUpdateError) {
      finishError = failureUpdateError;
    }
    console.error("[activity.process] Processing failed", {
      fileId,
      error: safeErrorMessage(error),
      finishError: finishError ? safeErrorMessage(finishError) : undefined,
    });
    return json({ error: "Could not read this activity file. Its saved original is still available for retry." }, 422);
  }
}

function safeErrorMessage(error: unknown) {
  const message = error instanceof Error ? error.message : "Unknown activity parsing error";
  return message.replace(/[\r\n\t]+/g, " ").slice(0, 500);
}

export default {
  async fetch(request: Request) {
    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
    return handlePost(request);
  },
};
