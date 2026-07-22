import type { IsoDate } from "../lib/training-calendar";

export type WorkoutKind = "rest" | "easy" | "quality" | "hyrox" | "long" | "race";
export type TrainingSessionId = `${IsoDate}:${WorkoutKind}`;

export type WeeklyPlanPreference = {
  weekStart: IsoDate;
  hyroxDay: HyroxDay;
};

export type CheckIn = {
  sessionId: TrainingSessionId;
  plannedFor: IsoDate;
  workoutKind: WorkoutKind;
  rpe: number;
  soreness: number;
  sleep: string;
  pain: boolean;
  note: string;
  actualMinutes?: string;
  distanceKm?: string;
  completedAt?: string;
};

export type UploadRecord = {
  id?: string;
  name: string;
  size: number;
  uploadedAt: string;
  status?: "uploaded" | "processing" | "ready" | "failed";
};

export type CoachRating = "right" | "too_easy" | "too_hard";

export type CoachRatingEvent = {
  recommendationId: string;
  rating: CoachRating;
  createdAt: string;
};

export type AthleteMetrics = {
  measuredAt: string;
  source: string;
  vo2Max: number;
  hrMax: number;
  ltHr: number;
  ltPaceSeconds: number;
  ltPower: number;
  weightKg: number;
  vt1Hr?: number;
  vt1PaceSeconds?: number;
  vt2Hr?: number;
  vt2PaceSeconds?: number;
  benchmarkDistanceKm?: number;
  benchmarkTimeSeconds?: number;
  benchmarkDate?: string;
};

export type HyroxDay = "sat" | "sun";
