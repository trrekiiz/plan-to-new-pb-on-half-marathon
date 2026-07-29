export type StravaConnection = {
  status: "connected" | "revoked" | "error";
  athleteId: string;
  athleteName: string;
  profileImageUrl: string | null;
  scope: string[];
  connectedAt: string | null;
  lastSyncedAt: string | null;
  historyBackfilledAt?: string | null;
  automaticSync: boolean;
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

export type StravaOperation =
  | "idle"
  | "loading"
  | "connecting"
  | "syncing"
  | "disconnecting";
