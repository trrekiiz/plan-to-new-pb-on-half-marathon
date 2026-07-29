const clientId = (process.env.STRAVA_CLIENT_ID || "").trim();
const clientSecret = (process.env.STRAVA_CLIENT_SECRET || "").trim();
const verifyToken = (process.env.STRAVA_WEBHOOK_VERIFY_TOKEN || "").trim();
const callbackUrl = (
  process.env.STRAVA_WEBHOOK_CALLBACK_URL
  || "https://run.kunchai.site/api/strava/webhook"
).trim();

if (!/^[1-9]\d*$/.test(clientId) || !clientSecret || !verifyToken) {
  throw new Error(
    "Set STRAVA_CLIENT_ID, STRAVA_CLIENT_SECRET and STRAVA_WEBHOOK_VERIFY_TOKEN before registering.",
  );
}

const endpoint = "https://www.strava.com/api/v3/push_subscriptions";
const existingResponse = await fetch(
  `${endpoint}?${new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
  })}`,
  { headers: { Accept: "application/json" } },
);
const existingPayload = await existingResponse.json().catch(() => null) as unknown;
if (!existingResponse.ok) {
  throw new Error(`Could not list Strava webhook subscriptions (${existingResponse.status}).`);
}

const subscriptions = Array.isArray(existingPayload)
  ? existingPayload.filter(
      (value): value is Record<string, unknown> =>
        Boolean(value) && typeof value === "object" && !Array.isArray(value),
    )
  : [];
const matching = subscriptions.find(
  (subscription) => subscription.callback_url === callbackUrl,
);

if (matching) {
  console.log(`Strava webhook already registered: ${String(matching.id)}`);
  process.exit(0);
}
if (subscriptions.length > 0) {
  throw new Error(
    `This Strava app already has a webhook at ${String(subscriptions[0].callback_url)}. `
    + "Review it before replacing the app's single allowed subscription.",
  );
}

const createResponse = await fetch(endpoint, {
  method: "POST",
  headers: {
    Accept: "application/json",
    "Content-Type": "application/x-www-form-urlencoded",
  },
  body: new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    callback_url: callbackUrl,
    verify_token: verifyToken,
  }),
});
const createPayload = await createResponse.json().catch(() => null) as Record<string, unknown> | null;
if (!createResponse.ok || !createPayload?.id) {
  throw new Error(
    `Could not register Strava webhook (${createResponse.status}): `
    + JSON.stringify(createPayload).slice(0, 500),
  );
}

console.log(`Registered Strava webhook: ${String(createPayload.id)}`);
