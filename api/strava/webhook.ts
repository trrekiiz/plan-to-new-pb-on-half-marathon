import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { waitUntil } from "@vercel/functions";
import {
  createServerActivityAutoMatcher,
  type StravaAutoMatchRow,
} from "../_lib/activity-auto-match.js";
import {
  athleteThresholds,
  buildStravaActivityRow,
  createStravaServiceClient,
  fetchStravaActivityBundle,
  freshStravaConnection,
  hasExpectedWebhookSubscription,
  hasRequiredStravaScopes,
  jsonResponse,
  loadStravaConfiguration,
  loadStravaWebhookVerifyToken,
  normalizeStravaScopes,
  parseWebhookEvent,
  safeErrorMessage,
  safeSecretEquals,
  StravaHttpError,
  upsertStravaActivity,
  type StravaServerConfiguration,
  type StravaWebhookEvent,
} from "../_lib/strava.js";

const MAX_WEBHOOK_BODY_BYTES = 64 * 1024;
const WEBHOOK_LEASE_MS = 2 * 60 * 1000;

type WebhookEventRow = {
  id: number;
  status: "pending" | "processing" | "processed" | "failed" | "ignored";
  attempt_count: number;
  processing_lease_expires_at: string | null;
};

function verificationResponse(request: Request) {
  const configuration = loadStravaWebhookVerifyToken();
  if ("error" in configuration) return jsonResponse({ error: configuration.error }, 503);
  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode") ?? "";
  const challenge = url.searchParams.get("hub.challenge") ?? "";
  const verifyToken = url.searchParams.get("hub.verify_token") ?? "";
  if (
    mode !== "subscribe"
    || !challenge
    || challenge.length > 1_000
    || !verifyToken
    || !safeSecretEquals(verifyToken, configuration.webhookVerifyToken)
  ) {
    return jsonResponse({ error: "Webhook verification failed." }, 403);
  }
  return jsonResponse({ "hub.challenge": challenge });
}

async function webhookBody(request: Request) {
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_WEBHOOK_BODY_BYTES) {
    throw new Error("Webhook body exceeds the size limit.");
  }
  const text = await request.text();
  if (!text || Buffer.byteLength(text, "utf8") > MAX_WEBHOOK_BODY_BYTES) {
    throw new Error("Webhook body is empty or exceeds the size limit.");
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error("Webhook body is not valid JSON.");
  }
}

async function persistWebhookEvent(
  serviceClient: SupabaseClient,
  event: StravaWebhookEvent,
) {
  const { data, error } = await serviceClient
    .from("strava_webhook_events")
    .upsert({
      subscription_id: event.subscription_id,
      object_type: event.object_type,
      object_id: event.object_id,
      aspect_type: event.aspect_type,
      strava_athlete_id: event.owner_id,
      event_time: event.event_time,
      payload: event,
      status: "pending",
      attempt_count: 0,
    }, {
      onConflict: "subscription_id,object_type,object_id,aspect_type,event_time",
      ignoreDuplicates: true,
    })
    .select("id,status,attempt_count,processing_lease_expires_at")
    .maybeSingle();
  if (error) throw error;
  if (data) return data as WebhookEventRow;

  const { data: existing, error: existingError } = await serviceClient
    .from("strava_webhook_events")
    .select("id,status,attempt_count,processing_lease_expires_at")
    .eq("subscription_id", event.subscription_id)
    .eq("object_type", event.object_type)
    .eq("object_id", event.object_id)
    .eq("aspect_type", event.aspect_type)
    .eq("event_time", event.event_time)
    .maybeSingle();
  if (existingError) throw existingError;
  return existing ? existing as WebhookEventRow : null;
}

async function claimWebhookEvent(
  serviceClient: SupabaseClient,
  eventRow: WebhookEventRow,
) {
  if (eventRow.attempt_count >= 10) return null;
  const leaseToken = randomUUID();
  const now = Date.now();
  if (
    eventRow.status === "processing"
    && Date.parse(eventRow.processing_lease_expires_at || "") > now
  ) {
    return null;
  }
  let claim = serviceClient
    .from("strava_webhook_events")
    .update({
      status: "processing",
      attempt_count: eventRow.attempt_count + 1,
      processing_lease_token: leaseToken,
      processing_lease_expires_at: new Date(now + WEBHOOK_LEASE_MS).toISOString(),
      processed_at: null,
      last_error: null,
    })
    .eq("id", eventRow.id);
  claim = eventRow.status === "processing"
    ? claim
      .eq("status", "processing")
      .lt("processing_lease_expires_at", new Date(now).toISOString())
    : claim.in("status", ["pending", "failed"]);
  const { data, error } = await claim.select("id").maybeSingle();
  if (error) throw error;
  return data ? leaseToken : null;
}

async function finishWebhookEvent(
  serviceClient: SupabaseClient,
  eventId: number,
  leaseToken: string,
  status: "processed" | "ignored",
) {
  const { error } = await serviceClient
    .from("strava_webhook_events")
    .update({
      status,
      processing_lease_token: null,
      processing_lease_expires_at: null,
      processed_at: new Date().toISOString(),
      last_error: null,
    })
    .eq("id", eventId)
    .eq("processing_lease_token", leaseToken);
  if (error) throw error;
}

async function failWebhookEvent(
  serviceClient: SupabaseClient,
  eventId: number,
  leaseToken: string,
  error: unknown,
) {
  const message = safeErrorMessage(error) || "Unknown webhook processing error";
  const { error: saveError } = await serviceClient
    .from("strava_webhook_events")
    .update({
      status: "failed",
      processing_lease_token: null,
      processing_lease_expires_at: null,
      processed_at: null,
      last_error: message,
    })
    .eq("id", eventId)
    .eq("processing_lease_token", leaseToken);
  if (saveError) {
    console.error("[strava.webhook] Could not record webhook failure", {
      eventId,
      error: safeErrorMessage(saveError),
    });
  }
}

async function connectionForAthlete(
  serviceClient: SupabaseClient,
  athleteId: number,
) {
  const { data, error } = await serviceClient
    .from("strava_connections")
    .select("*")
    .eq("strava_athlete_id", athleteId)
    .maybeSingle();
  if (error) throw error;
  return data as Record<string, unknown> | null;
}

async function processWebhookEvent(
  configuration: StravaServerConfiguration,
  eventRow: WebhookEventRow,
  event: StravaWebhookEvent,
) {
  const serviceClient = createStravaServiceClient(configuration);
  let leaseToken: string | null = null;
  try {
    leaseToken = await claimWebhookEvent(serviceClient, eventRow);
    if (!leaseToken) return;

    const rawConnection = await connectionForAthlete(serviceClient, event.owner_id);
    if (!rawConnection || rawConnection.status === "revoked") {
      await finishWebhookEvent(serviceClient, eventRow.id, leaseToken, "ignored");
      return;
    }
    const userId = typeof rawConnection.user_id === "string" ? rawConnection.user_id : "";
    if (!userId) throw new Error("Connected Strava athlete has no app user.");

    const { error: ownershipError } = await serviceClient
      .from("strava_webhook_events")
      .update({ user_id: userId })
      .eq("id", eventRow.id)
      .eq("processing_lease_token", leaseToken);
    if (ownershipError) throw ownershipError;

    if (event.object_type === "athlete") {
      const authorized = event.updates.authorized;
      if (authorized === false || authorized === "false") {
        const revokedAt = new Date().toISOString();
        const { error } = await serviceClient
          .from("strava_connections")
          .update({
            status: "revoked",
            access_token_ciphertext: null,
            refresh_token_ciphertext: null,
            token_expires_at: null,
            automatic_sync: false,
            revoked_at: revokedAt,
          })
          .eq("user_id", userId);
        if (error) throw error;
        await finishWebhookEvent(serviceClient, eventRow.id, leaseToken, "processed");
      } else {
        await finishWebhookEvent(serviceClient, eventRow.id, leaseToken, "ignored");
      }
      return;
    }

    const syncedAt = new Date().toISOString();
    if (event.aspect_type === "delete") {
      const { error } = await serviceClient
        .from("strava_activities")
        .update({
          deleted_at: syncedAt,
          source_updated_at: syncedAt,
          last_synced_at: syncedAt,
        })
        .eq("user_id", userId)
        .eq("strava_activity_id", event.object_id);
      if (error) throw error;
      const { error: syncError } = await serviceClient
        .from("strava_connections")
        .update({ last_synced_at: syncedAt })
        .eq("user_id", userId)
        .neq("status", "revoked");
      if (syncError) throw syncError;
      await finishWebhookEvent(serviceClient, eventRow.id, leaseToken, "processed");
      return;
    }

    const connection = await freshStravaConnection(
      serviceClient,
      userId,
      configuration,
    );
    if (!hasRequiredStravaScopes(normalizeStravaScopes(connection.row.granted_scopes))) {
      throw new Error("Connected Strava account is missing activity:read_all.");
    }
    const [thresholds, bundle] = await Promise.all([
      athleteThresholds(serviceClient, userId),
      fetchStravaActivityBundle(connection.accessToken, event.object_id),
    ]);
    const imported = buildStravaActivityRow(
      userId,
      connection.row.strava_athlete_id,
      bundle,
      thresholds,
      syncedAt,
    );
    const persisted = await upsertStravaActivity(serviceClient, imported);
    try {
      await createServerActivityAutoMatcher(
        serviceClient,
        userId,
      ).matchStravaRow(persisted as StravaAutoMatchRow);
    } catch (matchError) {
      // Importing provider truth must not fail because optional plan matching
      // could not resolve a weekly preference.
      console.error("[strava.webhook] Automatic session matching failed", {
        activityId: event.object_id,
        error: safeErrorMessage(matchError),
      });
    }
    const { error: syncError } = await serviceClient
      .from("strava_connections")
      .update({ status: "connected", last_synced_at: syncedAt })
      .eq("user_id", userId)
      .neq("status", "revoked");
    if (syncError) throw syncError;
    await finishWebhookEvent(serviceClient, eventRow.id, leaseToken, "processed");
  } catch (error) {
    console.error("[strava.webhook] Background processing failed", {
      eventId: eventRow.id,
      objectType: event.object_type,
      objectId: event.object_id,
      error: safeErrorMessage(error),
    });
    if (leaseToken) await failWebhookEvent(serviceClient, eventRow.id, leaseToken, error);
  }
}

async function receiveWebhook(request: Request) {
  const configuration = loadStravaConfiguration({
    requireWebhookToken: true,
    requireWebhookSubscriptionId: true,
  });
  if ("error" in configuration) return jsonResponse({ error: configuration.error }, 503);
  try {
    const event = parseWebhookEvent(await webhookBody(request));
    if (!hasExpectedWebhookSubscription(event, configuration.webhookSubscriptionId)) {
      return jsonResponse({ error: "Webhook subscription does not match." }, 403);
    }
    const serviceClient = createStravaServiceClient(configuration);
    const eventRow = await persistWebhookEvent(serviceClient, event);
    if (eventRow) {
      waitUntil(processWebhookEvent(configuration, eventRow, event));
    }
    return jsonResponse({ received: true });
  } catch (error) {
    if (
      error instanceof Error
      && (
        error.message.startsWith("Webhook body")
        || error.message === "Webhook body is not valid JSON."
      )
    ) {
      return jsonResponse({ error: error.message }, 400);
    }
    if (error instanceof StravaHttpError && error.status === 400) {
      return jsonResponse({ error: safeErrorMessage(error) }, 400);
    }
    console.error("[strava.webhook] Could not persist webhook event", {
      error: safeErrorMessage(error),
    });
    return jsonResponse({ error: "Webhook event could not be accepted." }, 503);
  }
}

export default {
  async fetch(request: Request) {
    if (request.method === "GET") return verificationResponse(request);
    if (request.method === "POST") return receiveWebhook(request);
    return jsonResponse({ error: "Method not allowed." }, 405, { Allow: "GET, POST" });
  },
};
