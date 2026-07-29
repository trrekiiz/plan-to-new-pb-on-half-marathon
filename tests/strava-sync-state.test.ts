import assert from "node:assert/strict";
import test from "node:test";
import {
  emptyPersistedStravaSyncState,
  loadPersistedStravaSyncState,
  parsePersistedStravaSyncCursor,
  savePersistedStravaSyncState,
  type StravaSyncStorage,
} from "../src/lib/strava-sync-state.ts";

function memoryStorage(): StravaSyncStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
}

test("persists a bounded cursor only for the same Strava connection", () => {
  const storage = memoryStorage();
  const connectedAt = "2026-07-29T12:00:00.000Z";
  const state = emptyPersistedStravaSyncState(connectedAt);
  state.cursors.sync = {
    version: 1,
    mode: "sync",
    after: 1_780_000_000,
    before: 1_785_000_000,
    page: 4,
    batchSize: 10,
    processed: 30,
    failed: 0,
    historyBackfill: true,
  };
  state.syncResumeAt = 1_800_000;
  savePersistedStravaSyncState(storage, "runner-1", state);

  assert.deepEqual(
    loadPersistedStravaSyncState(
      storage,
      "runner-1",
      connectedAt,
      1_000_000,
    ),
    state,
  );
  assert.deepEqual(
    loadPersistedStravaSyncState(
      storage,
      "runner-1",
      "2026-07-29T13:00:00.000Z",
      1_000_000,
    ).cursors,
    { sync: null, reanalyze: null },
  );
});

test("rejects tampered or internally inconsistent continuation cursors", () => {
  assert.equal(parsePersistedStravaSyncCursor({
    version: 1,
    mode: "sync",
    after: 10,
    before: 20,
    page: 5,
    batchSize: 10,
    processed: 10,
    failed: 0,
    historyBackfill: true,
  }, "sync"), null);
  assert.equal(parsePersistedStravaSyncCursor({
    version: 1,
    mode: "reanalyze",
    offset: 20,
    batchSize: 10,
    processed: 10,
    failed: 0,
  }, "reanalyze"), null);
});
