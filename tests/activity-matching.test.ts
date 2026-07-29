import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { createServer, type ViteDevServer } from "vite";

import type { AdaptiveSession } from "../src/lib/adaptive-plan";

type AppActivityMatchingModule = {
  buildActivitySessionWindow: (options: {
    today: "2026-10-14";
    hyroxDay: "sat";
    hyroxDaysByWeek?: Readonly<Record<string, "sat" | "sun">>;
    easyHrLow: number;
    easyHrHigh: number;
  }) => AdaptiveSession[];
  replaceCurrentWeekActivitySessions: (
    activityWindow: readonly AdaptiveSession[],
    currentSessions: readonly AdaptiveSession[],
  ) => AdaptiveSession[];
};

describe("historical activity matching sessions", () => {
  let server: ViteDevServer;
  let appModule: AppActivityMatchingModule;

  before(async () => {
    server = await createServer({
      appType: "custom",
      logLevel: "silent",
      server: { middlewareMode: true },
    });
    appModule = await server.ssrLoadModule("/src/App.tsx") as AppActivityMatchingModule;
  });

  after(async () => {
    await server.close();
  });

  it("covers the plan from its real start and the remainder of the current week", () => {
    const sessions = appModule.buildActivitySessionWindow({
      today: "2026-10-14",
      hyroxDay: "sat",
      easyHrLow: 156,
      easyHrHigh: 168,
    });

    assert.equal(sessions[0].plannedFor, "2026-07-20");
    assert.equal(sessions.at(-1)?.plannedFor, "2026-10-18");
    assert.equal(sessions.length, 91);
    assert.equal(new Set(sessions.map((session) => session.plannedFor)).size, 91);
    assert.equal(
      sessions.find((session) => session.plannedFor === "2026-09-15")?.kind,
      "quality",
    );
  });

  it("keeps historical HYROX choices independent from the current week", () => {
    const sessions = appModule.buildActivitySessionWindow({
      today: "2026-10-14",
      hyroxDay: "sun",
      hyroxDaysByWeek: {
        "2026-07-20": "sat",
      },
      easyHrLow: 156,
      easyHrHigh: 168,
    });

    assert.equal(
      sessions.find((session) => session.plannedFor === "2026-07-25")?.kind,
      "hyrox",
    );
    assert.equal(
      sessions.find((session) => session.plannedFor === "2026-10-18")?.kind,
      "hyrox",
    );
  });

  it("replaces current-week base slots with their adapted counterparts", () => {
    const activityWindow = appModule.buildActivitySessionWindow({
      today: "2026-10-14",
      hyroxDay: "sat",
      easyHrLow: 156,
      easyHrHigh: 168,
    });
    const currentSessions = activityWindow
      .filter((session) => session.plannedFor >= "2026-10-12")
      .map((session): AdaptiveSession =>
        session.plannedFor === "2026-10-13"
          ? {
              ...session,
              title: "Adapted tempo",
              adaptation: {
                recommendationKey: "test",
                decision: "deintensify",
                before: session.prescription,
                reasons: [],
              },
            }
          : session);

    const merged = appModule.replaceCurrentWeekActivitySessions(
      activityWindow,
      currentSessions,
    );

    assert.equal(
      merged.filter((session) => session.plannedFor === "2026-10-13").length,
      1,
    );
    assert.equal(
      merged.find((session) => session.plannedFor === "2026-10-13")?.title,
      "Adapted tempo",
    );
    assert.equal(
      merged.find((session) => session.plannedFor === "2026-10-06")?.id,
      activityWindow.find((session) => session.plannedFor === "2026-10-06")?.id,
    );
  });
});
