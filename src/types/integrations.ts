export type StravaConnection = {
  status: "connected" | "revoked" | "error";
  athleteId: string;
  athleteName: string;
  profileImageUrl: string | null;
  scope: string[];
  connectedAt: string | null;
  lastSyncedAt: string | null;
  automaticSync: boolean;
};

export type StravaSyncResult = {
  imported: number;
  updated: number;
  deleted: number;
  skipped: number;
  failed: number;
};

export type StravaOperation =
  | "idle"
  | "loading"
  | "connecting"
  | "syncing"
  | "disconnecting";
