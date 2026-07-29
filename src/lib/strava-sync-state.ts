import type {
  StravaSyncCursor,
  StravaSyncMode,
} from "../types/integrations";

const STORAGE_PREFIX = "sub2:strava-sync:v1:";
const MAX_BATCH_SIZE = 10;
const MAX_BATCHES = 500;
const MAX_RESUME_DELAY_MS = 24 * 60 * 60 * 1_000;

export type PersistedStravaSyncState = {
  version: 1;
  connectedAt: string;
  cursors: Record<StravaSyncMode, StravaSyncCursor | null>;
  syncResumeAt: number | null;
};

export type StravaSyncStorage = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
>;

function nonNegativeInteger(value: unknown) {
  return Number.isSafeInteger(value) && Number(value) >= 0
    ? Number(value)
    : null;
}

export function parsePersistedStravaSyncCursor(
  value: unknown,
  expectedMode: StravaSyncMode,
): StravaSyncCursor | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (row.version !== 1 || row.mode !== expectedMode) return null;

  const batchSize = nonNegativeInteger(row.batchSize);
  const processed = nonNegativeInteger(row.processed);
  const failed = nonNegativeInteger(row.failed);
  if (
    batchSize === null
    || batchSize < 1
    || batchSize > MAX_BATCH_SIZE
    || processed === null
    || failed === null
    || failed > processed
  ) {
    return null;
  }

  if (expectedMode === "sync") {
    const after = nonNegativeInteger(row.after);
    const before = nonNegativeInteger(row.before);
    const page = nonNegativeInteger(row.page);
    if (
      after === null
      || before === null
      || before <= after
      || page === null
      || page < 1
      || page > MAX_BATCHES
      || processed !== (page - 1) * batchSize
      || typeof row.historyBackfill !== "boolean"
    ) {
      return null;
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
      historyBackfill: row.historyBackfill,
    };
  }

  const offset = nonNegativeInteger(row.offset);
  if (offset === null || offset !== processed || offset > MAX_BATCHES * batchSize) {
    return null;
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

export function emptyPersistedStravaSyncState(
  connectedAt: string,
): PersistedStravaSyncState {
  return {
    version: 1,
    connectedAt,
    cursors: {
      sync: null,
      reanalyze: null,
    },
    syncResumeAt: null,
  };
}

export function loadPersistedStravaSyncState(
  storage: StravaSyncStorage,
  userId: string,
  connectedAt: string,
  now = Date.now(),
) {
  const empty = emptyPersistedStravaSyncState(connectedAt);
  if (!userId || !connectedAt) return empty;
  try {
    const encoded = storage.getItem(`${STORAGE_PREFIX}${userId}`);
    if (!encoded) return empty;
    const value = JSON.parse(encoded) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) return empty;
    const row = value as Record<string, unknown>;
    if (row.version !== 1 || row.connectedAt !== connectedAt) return empty;
    const cursors = row.cursors && typeof row.cursors === "object" && !Array.isArray(row.cursors)
      ? row.cursors as Record<string, unknown>
      : {};
    const rawResumeAt = nonNegativeInteger(row.syncResumeAt);
    const syncResumeAt = rawResumeAt !== null
      && rawResumeAt > now
      && rawResumeAt <= now + MAX_RESUME_DELAY_MS
      ? rawResumeAt
      : null;
    return {
      version: 1,
      connectedAt,
      cursors: {
        sync: parsePersistedStravaSyncCursor(cursors.sync, "sync"),
        reanalyze: parsePersistedStravaSyncCursor(cursors.reanalyze, "reanalyze"),
      },
      syncResumeAt,
    } satisfies PersistedStravaSyncState;
  } catch {
    return empty;
  }
}

export function savePersistedStravaSyncState(
  storage: StravaSyncStorage,
  userId: string,
  state: PersistedStravaSyncState,
) {
  if (!userId || !state.connectedAt) return;
  storage.setItem(`${STORAGE_PREFIX}${userId}`, JSON.stringify(state));
}

export function clearPersistedStravaSyncState(
  storage: StravaSyncStorage,
  userId: string,
) {
  if (!userId) return;
  storage.removeItem(`${STORAGE_PREFIX}${userId}`);
}
