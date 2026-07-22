export type ReadinessLabel = "poor" | "low" | "moderate" | "high" | "prime" | "unknown";

export type ReadinessImportStatus = "uploaded" | "parsing" | "needs_review" | "confirmed" | "failed";

export type ReadinessDraft = {
  importId?: string;
  imageName?: string;
  readinessDate: string;
  readinessScore: number | null;
  readinessLabel: ReadinessLabel;
  sleepScore: number | null;
  recoveryHours: number | null;
  hrvStatus: string;
  acuteLoadStatus: string;
  sleepHistoryStatus: string;
  stressHistoryStatus: string;
  energy: number;
  legSoreness: number;
  workStress: number;
  pain: boolean;
  illness: boolean;
  notes: string;
  confidence: number | null;
  parseError?: string;
};

export type DailyReadiness = Omit<ReadinessDraft, "importId" | "imageName" | "confidence" | "parseError"> & {
  id: string;
  sourceImportId?: string;
  source: "garmin_screenshot" | "manual";
  confirmedAt: string;
};

export type ParsedReadinessPayload = {
  capturedDate: string | null;
  readinessScore: number | null;
  readinessLabel: ReadinessLabel | null;
  sleepScore: number | null;
  recoveryHours: number | null;
  hrvStatus: string | null;
  acuteLoadStatus: string | null;
  sleepHistoryStatus: string | null;
  stressHistoryStatus: string | null;
  confidence: number | null;
  notes: string | null;
};

export function localDateString(date = new Date()) {
  const offsetDate = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return offsetDate.toISOString().slice(0, 10);
}

export function emptyReadinessDraft(date = localDateString()): ReadinessDraft {
  return {
    readinessDate: date,
    readinessScore: null,
    readinessLabel: "unknown",
    sleepScore: null,
    recoveryHours: null,
    hrvStatus: "",
    acuteLoadStatus: "",
    sleepHistoryStatus: "",
    stressHistoryStatus: "",
    energy: 3,
    legSoreness: 0,
    workStress: 3,
    pain: false,
    illness: false,
    notes: "",
    confidence: null,
  };
}
