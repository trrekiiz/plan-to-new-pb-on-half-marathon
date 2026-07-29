import assert from "node:assert/strict";
import test from "node:test";
import {
  appViewFromHref,
  hrefForAppView,
  hrefWithoutStravaCallback,
  stravaCallbackFromHref,
} from "../src/lib/app-route.ts";

test("reads a valid initial view and falls back safely", () => {
  assert.equal(appViewFromHref("https://run.kunchai.site/?view=profile"), "profile");
  assert.equal(appViewFromHref("https://run.kunchai.site/?view=unknown"), "today");
});

test("replaces the OAuth return view when mobile navigation changes", () => {
  assert.equal(
    hrefForAppView(
      "https://run.kunchai.site/?view=profile&strava=connected",
      "upload",
    ),
    "/?view=upload&strava=connected",
  );
});

test("consumes Strava callback parameters without losing the selected view", () => {
  const callbackHref =
    "https://run.kunchai.site/?view=profile&strava=connected&strava_error=none";
  assert.equal(stravaCallbackFromHref(callbackHref), "connected");
  assert.equal(hrefWithoutStravaCallback(callbackHref), "/?view=profile");
  assert.equal(stravaCallbackFromHref("https://run.kunchai.site/?strava=denied"), "denied");
  assert.equal(stravaCallbackFromHref("https://run.kunchai.site/?strava=failed"), "error");
});
