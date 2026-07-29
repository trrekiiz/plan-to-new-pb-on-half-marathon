import { createHash } from "node:crypto";
import type { ActivityFileType, ActivitySummary, ActivityThresholds } from "../../src/types/activity";
import { parseFitActivity } from "./activity-fit";
import { MAX_ACTIVITY_BYTES, summarizeActivity } from "./activity-summary";
import { parseGpxActivity, parseTcxActivity } from "./activity-xml";

export function parseActivityFile(
  fileType: ActivityFileType,
  bytes: Uint8Array,
  thresholds: ActivityThresholds,
): ActivitySummary {
  if (!bytes.byteLength) throw new Error("Activity file is empty");
  if (bytes.byteLength > MAX_ACTIVITY_BYTES) throw new Error("Activity file exceeds the 50 MB limit");

  const raw = fileType === "fit"
    ? parseFitActivity(bytes)
    : fileType === "gpx"
      ? parseGpxActivity(bytes)
      : parseTcxActivity(bytes);

  return summarizeActivity(raw, thresholds, sha256Hex(bytes));
}

export function sha256Hex(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}
