import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildStravaActivityRow,
  decryptStravaToken,
  defaultStravaSyncAfter,
  encryptStravaToken,
  hashOAuthState,
  hasExpectedWebhookSubscription,
  hasRequiredStravaScopes,
  listStravaActivityBatch,
  newOAuthState,
  normalizeStravaScopes,
  oauthCallbackUrl,
  oauthStateExpiresAt,
  parseSyncRequest,
  parseTokenEncryptionKey,
  parseWebhookEvent,
  reanalyzeStoredStravaActivity,
  safeInternalReturnPath,
  shouldSkipExistingStravaBackfillActivity,
  stravaAuthorizeUrl,
  webhookEventKey,
  type StravaServerConfiguration,
} from "../api/_lib/strava.ts";

const encryptionKey = Buffer.alloc(32, 7);
const configuration: StravaServerConfiguration = {
  supabaseUrl: "https://project.supabase.co",
  supabaseAnonKey: "anon-key",
  supabaseServiceRoleKey: "service-role-key",
  clientId: "12345",
  clientSecret: "client-secret",
  tokenEncryptionKey: encryptionKey,
  webhookVerifyToken: "webhook-token",
  webhookSubscriptionId: 77001,
};

describe("Strava server security helpers", () => {
  it("accepts only 32-byte base64 keys and authenticates encrypted tokens", () => {
    assert.deepEqual(
      parseTokenEncryptionKey(encryptionKey.toString("base64")),
      encryptionKey,
    );
    assert.equal(parseTokenEncryptionKey(Buffer.alloc(31).toString("base64")), null);
    assert.equal(parseTokenEncryptionKey("not base64!"), null);

    const first = encryptStravaToken("refresh-secret", encryptionKey);
    const second = encryptStravaToken("refresh-secret", encryptionKey);
    assert.notEqual(first, second);
    assert.equal(decryptStravaToken(first, encryptionKey), "refresh-secret");

    const parts = first.split(".");
    parts[3] = `${parts[3][0] === "A" ? "B" : "A"}${parts[3].slice(1)}`;
    assert.throws(() => decryptStravaToken(parts.join("."), encryptionKey));
  });

  it("generates opaque OAuth state and stores only a deterministic hash", () => {
    const { state, stateHash } = newOAuthState();
    assert.match(state, /^[A-Za-z0-9_-]{40,100}$/);
    assert.match(stateHash, /^[0-9a-f]{64}$/);
    assert.equal(stateHash, hashOAuthState(state));
    assert.equal(stateHash.includes(state), false);
    assert.equal(
      oauthStateExpiresAt(Date.parse("2026-07-29T00:00:00.000Z")),
      "2026-07-29T00:10:00.000Z",
    );
  });

  it("keeps OAuth return paths internal and callback origins HTTPS or local", () => {
    assert.equal(safeInternalReturnPath("/?view=profile"), "/?view=profile");
    assert.equal(safeInternalReturnPath("//attacker.example/path"), "/");
    assert.equal(safeInternalReturnPath("https://attacker.example"), "/");
    assert.equal(safeInternalReturnPath("/safe\\evil"), "/");
    assert.equal(
      oauthCallbackUrl(new Request("https://run.example/api/strava/connect")),
      "https://run.example/api/strava/callback",
    );
    assert.equal(
      oauthCallbackUrl(new Request("http://localhost:5173/api/strava/connect")),
      "http://localhost:5173/api/strava/callback",
    );
    assert.throws(() =>
      oauthCallbackUrl(new Request("http://run.example/api/strava/connect")));
  });

  it("always requests private-activity access and validates granted scopes", () => {
    const authorize = new URL(stravaAuthorizeUrl(
      configuration,
      "https://run.example/api/strava/callback",
      "opaque-state",
    ));
    assert.equal(authorize.origin, "https://www.strava.com");
    assert.equal(authorize.pathname, "/oauth/authorize");
    assert.equal(authorize.searchParams.get("scope"), "read,activity:read_all");
    assert.equal(authorize.searchParams.get("state"), "opaque-state");
    assert.deepEqual(
      normalizeStravaScopes("activity:read_all,read read"),
      ["activity:read_all", "read"],
    );
    assert.equal(hasRequiredStravaScopes(["read", "activity:read_all"]), true);
    assert.equal(hasRequiredStravaScopes(["read", "activity:read"]), false);
  });
});

describe("Strava event and import helpers", () => {
  it("validates and deterministically identifies webhook events", () => {
    const event = parseWebhookEvent({
      object_type: "activity",
      object_id: 99001,
      aspect_type: "update",
      updates: { title: "Easy run" },
      owner_id: 88001,
      subscription_id: 77001,
      event_time: 1785300000,
    });
    assert.equal(
      webhookEventKey(event),
      "77001:activity:99001:update:1785300000",
    );
    assert.equal(hasExpectedWebhookSubscription(event, 77001), true);
    assert.equal(hasExpectedWebhookSubscription(event, 77002), false);
    assert.equal(hasExpectedWebhookSubscription(event, null), false);
    assert.throws(() => parseWebhookEvent({
      object_type: "route",
      object_id: 1,
      aspect_type: "update",
      owner_id: 2,
      subscription_id: 3,
      event_time: 4,
    }));
  });

  it("bounds normal syncs to the 90-day window with a three-day overlap", () => {
    const now = Date.parse("2026-07-29T00:00:00.000Z") / 1000;
    assert.equal(
      defaultStravaSyncAfter(null, now),
      now - 90 * 24 * 60 * 60,
    );
    assert.equal(
      defaultStravaSyncAfter("2026-07-28T00:00:00.000Z", now),
      now - 90 * 24 * 60 * 60,
    );
    assert.equal(
      defaultStravaSyncAfter(
        "2026-07-28T00:00:00.000Z",
        now,
        "2026-07-29T00:00:00.000Z",
      ),
      Date.parse("2026-07-25T00:00:00.000Z") / 1000,
    );
    assert.equal(
      defaultStravaSyncAfter(
        "2020-01-01T00:00:00.000Z",
        now,
        "2026-07-01T00:00:00.000Z",
      ),
      now - 90 * 24 * 60 * 60,
    );
  });

  it("uses bounded, mode-specific continuation cursors", () => {
    const initial = parseSyncRequest({
      mode: "sync",
      maxActivities: 500,
    });
    assert.equal(initial.mode, "sync");
    assert.equal(initial.maxActivities, 10);
    assert.equal(initial.cursor, null);

    const continuation = parseSyncRequest({
      mode: "sync",
      maxActivities: 1,
      cursor: {
        version: 1,
        mode: "sync",
        after: 1780000000,
        before: 1785000000,
        page: 3,
        batchSize: 10,
        processed: 20,
        failed: 1,
        historyBackfill: true,
      },
    });
    assert.equal(continuation.maxActivities, 10);
    assert.deepEqual(continuation.cursor, {
      version: 1,
      mode: "sync",
      after: 1780000000,
      before: 1785000000,
      page: 3,
      batchSize: 10,
      processed: 20,
      failed: 1,
      historyBackfill: true,
    });
    assert.deepEqual(
      parseSyncRequest({
        mode: "reanalyze",
        cursor: {
          version: 1,
          mode: "reanalyze",
          offset: 10,
          batchSize: 10,
          processed: 10,
          failed: 0,
        },
      }).cursor,
      {
        version: 1,
        mode: "reanalyze",
        offset: 10,
        batchSize: 10,
        processed: 10,
        failed: 0,
      },
    );
    assert.throws(() => parseSyncRequest({
      mode: "reanalyze",
      cursor: {
        version: 1,
        mode: "sync",
        after: 1,
        before: 2,
        page: 1,
        batchSize: 10,
        processed: 0,
        failed: 0,
        historyBackfill: true,
      },
    }));
    assert.throws(() => parseSyncRequest({ mode: "unsupported" }));
  });

  it("skips already-persisted detail requests only during history recovery", () => {
    const existing = new Set(["99001"]);
    assert.equal(
      shouldSkipExistingStravaBackfillActivity(true, existing, 99001),
      true,
    );
    assert.equal(
      shouldSkipExistingStravaBackfillActivity(false, existing, 99001),
      false,
    );
    assert.equal(
      shouldSkipExistingStravaBackfillActivity(true, existing, 99002),
      false,
    );
  });

  it("probes the next bounded page so hasMore is exact", async () => {
    const originalFetch = globalThis.fetch;
    const requestedPages: number[] = [];
    globalThis.fetch = (async (input) => {
      const url = new URL(String(input));
      const page = Number(url.searchParams.get("page"));
      requestedPages.push(page);
      const count = page === 1 ? 10 : page === 2 ? 1 : 0;
      return Response.json(
        Array.from({ length: count }, (_, index) => ({
          id: page * 100 + index + 1,
          name: `Activity ${page}-${index + 1}`,
        })),
      );
    }) as typeof fetch;

    try {
      const first = await listStravaActivityBatch("access-token", {
        after: 1780000000,
        before: 1785000000,
        page: 1,
        batchSize: 10,
      });
      assert.equal(first.activities.length, 10);
      assert.equal(first.hasMore, true);
      assert.deepEqual(requestedPages, [1, 2]);

      requestedPages.length = 0;
      const second = await listStravaActivityBatch("access-token", {
        after: 1780000000,
        before: 1785000000,
        page: 2,
        batchSize: 10,
      });
      assert.equal(second.activities.length, 1);
      assert.equal(second.hasMore, false);
      assert.deepEqual(requestedPages, [2]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("normalizes a Strava activity through the shared analyzer and DB schema", () => {
    const imported = buildStravaActivityRow(
      "9f55bd38-5b8f-46de-9724-028d65b9fdb6",
      88001,
      {
        activity: {
          id: 99001,
          athlete: { id: 88001 },
          name: "Morning easy",
          sport_type: "Run",
          start_date: "2026-07-24T17:30:00.000Z",
          start_date_local: "2026-07-25T00:30:00Z",
          timezone: "(GMT+07:00) Asia/Bangkok",
          moving_time: 20,
          elapsed_time: 25,
          distance: 100,
          average_heartrate: 150,
          max_heartrate: 160,
          average_watts: 210,
          max_watts: 250,
        },
        streams: {
          time: { data: [0, 10, 20] },
          distance: { data: [0, 45, 100] },
          heartrate: { data: [140, 150, 160] },
          watts: { data: [190, 210, 230] },
        },
        laps: [],
        streamError: null,
      },
      { hrMax: 209, ltHr: 192, ltPower: 299, vt1Hr: null },
      "2026-07-29T00:00:00.000Z",
    );

    assert.equal(imported.summary.sourceFormat, "strava");
    assert.equal(imported.row.activity_date, "2026-07-25");
    assert.equal(imported.row.start_date_local, "2026-07-25T00:30:00");
    assert.equal(imported.row.average_heart_rate, 150);
    assert.equal(imported.row.maximum_heart_rate, 160);
    assert.equal(imported.row.average_watts, 210);
    assert.equal(imported.row.maximum_watts, 250);
    assert.deepEqual(imported.row.summary, imported.summary);
    assert.throws(() => buildStravaActivityRow(
      "9f55bd38-5b8f-46de-9724-028d65b9fdb6",
      88002,
      {
        activity: {
          id: 99001,
          athlete: { id: 88001 },
          start_date: "2026-07-24T17:30:00.000Z",
        },
        streams: {},
        laps: [],
        streamError: null,
      },
      { hrMax: 209, ltHr: 192, ltPower: 299 },
    ));

    const reanalyzed = reanalyzeStoredStravaActivity(
      {
        id: "7bf7d8bd-aa12-46ae-9c96-fd83e456830c",
        user_id: "9f55bd38-5b8f-46de-9724-028d65b9fdb6",
        strava_activity_id: 99001,
        strava_athlete_id: 88001,
        source_payload: imported.row.source_payload,
        summary: imported.summary,
      },
      { hrMax: 205, ltHr: 180, ltPower: 280, vt1Hr: 160 },
    );
    assert.deepEqual(reanalyzed.thresholds, {
      hrMax: 205,
      ltHr: 180,
      ltPower: 280,
      vt1Hr: 160,
    });
    assert.equal(reanalyzed.sourceSha256, imported.summary.sourceSha256);
    assert.notDeepEqual(
      reanalyzed.heartRateZones,
      imported.summary.heartRateZones,
    );
  });
});
