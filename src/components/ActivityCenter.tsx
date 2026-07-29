import {
  Activity,
  AlertTriangle,
  BarChart3,
  CalendarCheck,
  Check,
  CheckCircle2,
  CloudUpload,
  CopyCheck,
  Database,
  FileBarChart,
  Gauge,
  HeartPulse,
  Hourglass,
  Link2,
  RotateCcw,
  Route,
  Timer,
  Unlink,
  Upload,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import type { AdaptivePlanProposal } from "../lib/adaptive-plan";
import type { SessionPrescription } from "../lib/training-plan";
import { cn } from "../lib/utils";
import type {
  ActivityLap,
  ActivityPlannedSession,
  ActivityProcessingStatus,
  ActivityRecord,
  ActivitySummary,
} from "../types/activity";

type ActivityFeedback = NonNullable<ActivityRecord["feedback"]>;

export type ActivityCenterProps = {
  activities: readonly ActivityRecord[];
  plannedSessions: readonly ActivityPlannedSession[];
  processingIds?: readonly string[];
  selectedActivityId?: string | null;
  loading?: boolean;
  error?: string;
  cloudEnabled?: boolean;
  adaptiveProposal?: AdaptivePlanProposal | null;
  onSelectActivity?: (activityId: string) => void;
  onOpenPlan?: () => void;
  onUpload: (files: File[]) => void | Promise<void>;
  onProcess: (activityId: string) => void | Promise<void>;
  onLinkSession: (activityId: string, sessionId: string | null) => void | Promise<void>;
  onRetry: (activityId: string) => void | Promise<void>;
};

type StatusPresentation = {
  label: string;
  detail: string;
  icon: LucideIcon;
  badgeClass: string;
};

const statusPresentation: Record<ActivityProcessingStatus, StatusPresentation> = {
  uploaded: {
    label: "รอวิเคราะห์",
    detail: "ไฟล์ถึงระบบแล้ว แต่ยังไม่มีข้อมูลการซ้อม",
    icon: CloudUpload,
    badgeClass: "border-ink/25 bg-fog text-ink",
  },
  processing: {
    label: "กำลังอ่านข้อมูล",
    detail: "ระบบกำลังแยก metrics, laps และเวลาในกิจกรรม",
    icon: Hourglass,
    badgeClass: "border-ink bg-ink text-sheet",
  },
  ready: {
    label: "วิเคราะห์แล้ว",
    detail: "ข้อมูลพร้อมใช้กับ feedback และตารางซ้อม",
    icon: CheckCircle2,
    badgeClass: "border-moss bg-moss text-sheet",
  },
  failed: {
    label: "อ่านไม่สำเร็จ",
    detail: "ข้อมูลต้นทางยังอยู่ แต่การแปลงกิจกรรมเกิดข้อผิดพลาด",
    icon: AlertTriangle,
    badgeClass: "border-coral bg-coral text-ink",
  },
};

const primaryButtonClass =
  "inline-flex min-h-11 touch-manipulation items-center justify-center gap-2 bg-ink px-5 font-display text-sm font-semibold text-sheet outline-none hover:bg-moss focus-visible:ring-2 focus-visible:ring-coral focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50";

const secondaryButtonClass =
  "inline-flex min-h-11 touch-manipulation items-center justify-center gap-2 border border-ink bg-sheet px-5 font-display text-sm font-semibold text-ink outline-none hover:bg-fog focus-visible:ring-2 focus-visible:ring-coral focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50";

function isFiniteNumber(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function formatDuration(totalSeconds: number | null | undefined) {
  if (!isFiniteNumber(totalSeconds) || totalSeconds < 0) return "—";
  const rounded = Math.round(totalSeconds);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const seconds = rounded % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
    : `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function formatPace(secondsPerKm: number | null | undefined) {
  if (!isFiniteNumber(secondsPerKm) || secondsPerKm <= 0) return "—";
  const rounded = Math.round(secondsPerKm);
  return `${Math.floor(rounded / 60)}:${String(rounded % 60).padStart(2, "0")}`;
}

function formatDecimal(value: number | null | undefined, digits = 1) {
  return isFiniteNumber(value) ? value.toFixed(digits) : "—";
}

function formatInteger(value: number | null | undefined) {
  return isFiniteNumber(value) ? Math.round(value).toLocaleString("th-TH") : "—";
}

function formatFileSize(size: number) {
  if (!Number.isFinite(size) || size < 0) return "ไม่ทราบขนาด";
  if (size >= 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(size / 1024)).toLocaleString("th-TH")} KB`;
}

function formatDateTime(value: string | null | undefined) {
  if (!value) return "ไม่พบเวลา";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("th-TH", {
    timeZone: "Asia/Bangkok",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function formatSessionDate(value: string) {
  const date = new Date(`${value}T12:00:00+07:00`);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("th-TH", {
    timeZone: "Asia/Bangkok",
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(date);
}

function normalizedConfidence(value: number | null | undefined) {
  if (!isFiniteNumber(value)) return null;
  return Math.max(0, Math.min(100, value <= 1 ? value * 100 : value));
}

function resolveStatus(activity: ActivityRecord, processingIds: readonly string[]) {
  return processingIds.includes(activity.id) ? "processing" : activity.status;
}

function ActivityStatusBadge({ status }: { status: ActivityProcessingStatus }) {
  const presentation = statusPresentation[status];
  const StatusIcon = presentation.icon;
  return (
    <span className={cn("inline-flex items-center gap-1.5 border px-2.5 py-1 text-xs font-medium", presentation.badgeClass)}>
      <StatusIcon aria-hidden="true" className="size-3.5" />
      {presentation.label}
    </span>
  );
}

function LoadingState() {
  return (
    <div role="status" aria-live="polite" aria-label="กำลังโหลดกิจกรรม" className="grid gap-5 xl:grid-cols-[19rem_minmax(0,1fr)]">
      <div className="border border-ink bg-sheet p-4">
        <div className="h-4 w-28 bg-fog" />
        <div className="mt-5 grid gap-3">
          {[0, 1, 2].map((item) => (
            <div key={item} className="grid min-h-20 grid-cols-[2.75rem_minmax(0,1fr)] items-center gap-3 border border-ink/15 p-3">
              <div className="size-11 bg-fog" />
              <div className="grid gap-2">
                <div className="h-3 w-4/5 bg-fog" />
                <div className="h-3 w-2/5 bg-fog" />
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="border border-ink bg-sheet p-5 sm:p-8">
        <div className="h-5 w-36 bg-fog" />
        <div className="mt-5 h-10 w-3/5 bg-fog" />
        <div className="mt-8 grid grid-cols-2 gap-px bg-ink/20 md:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((item) => (
            <div key={item} className="h-24 bg-sheet p-4">
              <div className="h-3 w-16 bg-fog" />
              <div className="mt-4 h-6 w-20 bg-fog" />
            </div>
          ))}
        </div>
        <span className="sr-only">กำลังโหลดข้อมูลกิจกรรม กรุณารอสักครู่</span>
      </div>
    </div>
  );
}

function EmptyState({ onUpload }: { onUpload: () => void }) {
  return (
    <section className="grid min-h-96 place-items-center border border-ink bg-sheet p-6 text-center sm:p-10">
      <div className="max-w-xl">
        <div className="mx-auto grid size-16 place-items-center bg-coral">
          <FileBarChart aria-hidden="true" className="size-7" />
        </div>
        <p className="mt-6 font-display text-xs font-semibold uppercase text-coral">Activity pipeline</p>
        <h2 className="mt-2 font-display text-3xl font-semibold text-balance sm:text-4xl">
          อัปโหลดแล้วต้องได้คำตอบ ไม่ใช่แค่ที่เก็บไฟล์
        </h2>
        <p className="mx-auto mt-4 max-w-lg text-base leading-7 text-pretty text-ink/65">
          นำเข้า FIT, GPX หรือ TCX เพื่ออ่านระยะ เวลา HR, Power, laps และจับคู่กับ session ที่วางไว้
        </p>
        <button type="button" onClick={onUpload} className={cn(primaryButtonClass, "mt-7")}>
          <Upload aria-hidden="true" className="size-5" />
          อัปโหลดกิจกรรมแรก
        </button>
      </div>
    </section>
  );
}

function ActivityList({
  activities,
  processingIds,
  selectedActivityId,
  onSelect,
}: {
  activities: readonly ActivityRecord[];
  processingIds: readonly string[];
  selectedActivityId: string;
  onSelect: (activityId: string) => void;
}) {
  return (
    <aside className="border border-ink bg-sheet" aria-label="รายการกิจกรรม">
      <div className="flex items-end justify-between gap-4 border-b border-ink/20 p-4">
        <div>
          <p className="font-display text-xs font-semibold uppercase text-coral">Activity log</p>
          <h2 className="mt-1 font-display text-xl font-semibold text-balance">กิจกรรมล่าสุด</h2>
        </div>
        <span className="text-sm tabular-nums text-ink/55">{activities.length}</span>
      </div>
      <div className="max-h-80 overflow-y-auto xl:max-h-[calc(100dvh-15rem)]">
        {activities.map((activity) => {
          const status = resolveStatus(activity, processingIds);
          const selected = activity.id === selectedActivityId;
          const startedAt = activity.summary?.startTime;
          return (
            <button
              key={activity.id}
              type="button"
              aria-current={selected ? "true" : undefined}
              onClick={() => onSelect(activity.id)}
              className={cn(
                "grid min-h-24 w-full touch-manipulation grid-cols-[2.75rem_minmax(0,1fr)] gap-3 border-b border-ink/15 p-4 text-left outline-none last:border-b-0 hover:bg-fog focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-coral",
                selected && "bg-ink text-sheet hover:bg-ink",
              )}
            >
              <span className={cn("grid size-11 place-items-center border border-ink/20 bg-sheet text-ink", selected && "border-sheet/30 bg-coral")}>
                <Activity aria-hidden="true" className="size-5" />
              </span>
              <span className="min-w-0">
                <span className="line-clamp-2 break-all text-sm font-semibold">{activity.name}</span>
                <span className={cn("mt-1 block text-xs tabular-nums text-ink/55", selected && "text-sheet/60")}>
                  {startedAt ? formatDateTime(startedAt) : formatDateTime(activity.uploadedAt)}
                </span>
                <span className={cn(
                  "mt-1 block font-display text-[0.65rem] font-semibold uppercase tracking-wide text-ink/45",
                  selected && "text-sheet/55",
                )}>
                  {activity.source === "strava"
                    ? "Strava sync"
                    : activity.fileType
                      ? `${activity.fileType} upload`
                      : "File upload"}
                </span>
                <span className="mt-2 inline-block">
                  <ActivityStatusBadge status={status} />
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </aside>
  );
}

type MetricItem = {
  label: string;
  value: string;
  unit?: string;
  icon: LucideIcon;
};

function SummaryMetrics({ summary }: { summary: ActivitySummary }) {
  const metrics: MetricItem[] = [
    { label: "ระยะ", value: formatDecimal(summary.distanceMeters / 1000, 2), unit: "กม.", icon: Route },
    { label: "เวลาที่เคลื่อนที่", value: formatDuration(summary.movingSeconds ?? summary.durationSeconds), icon: Timer },
    { label: "เพซเฉลี่ย", value: formatPace(summary.averagePaceSecondsPerKm), unit: "/กม.", icon: Gauge },
    { label: "HR เฉลี่ย / สูงสุด", value: `${formatInteger(summary.heartRate.average)} / ${formatInteger(summary.heartRate.maximum)}`, unit: "bpm", icon: HeartPulse },
    { label: "Power เฉลี่ย", value: formatInteger(summary.power.average), unit: "W", icon: Zap },
    { label: "ไต่สะสม", value: formatInteger(summary.elevation.ascentMeters), unit: "ม.", icon: BarChart3 },
  ];

  return (
    <section aria-labelledby="activity-summary-heading">
      <div className="flex items-center justify-between gap-4">
        <h3 id="activity-summary-heading" className="font-display text-xl font-semibold text-balance">สรุปกิจกรรม</h3>
        {summary.sport && <span className="border border-ink/20 px-2.5 py-1 text-xs font-medium">{summary.sport}</span>}
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-px border border-ink bg-ink md:grid-cols-3 2xl:grid-cols-6">
        {metrics.map((metric) => {
          const MetricIcon = metric.icon;
          return (
            <div key={metric.label} className="min-w-0 bg-sheet p-4">
              <dt className="flex items-center gap-2 text-xs text-ink/55">
                <MetricIcon aria-hidden="true" className="size-4 shrink-0" />
                <span>{metric.label}</span>
              </dt>
              <dd className="mt-3 break-words font-display text-xl font-semibold tabular-nums text-ink">
                {metric.value}
                {metric.unit && <span className="ml-1 text-xs font-medium text-ink/55">{metric.unit}</span>}
              </dd>
            </div>
          );
        })}
      </dl>

      <dl className="mt-3 grid gap-px border border-ink/20 bg-ink/20 sm:grid-cols-2 lg:grid-cols-4">
        <SecondaryMetric label="Cadence" value={formatInteger(summary.cadence.average)} unit="spm" />
        <SecondaryMetric label="แคลอรี" value={formatInteger(summary.calories)} unit="kcal" />
        <SecondaryMetric label="Aerobic effect" value={formatDecimal(summary.aerobicTrainingEffect, 1)} />
        <SecondaryMetric label="Anaerobic effect" value={formatDecimal(summary.anaerobicTrainingEffect, 1)} />
      </dl>

      {summary.warnings.length > 0 && (
        <div className="mt-3 border-l-4 border-coral bg-coral/10 px-4 py-3">
          <p className="text-xs font-medium text-ink/55">Parser notes</p>
          <ul className="mt-2 grid gap-1 text-sm leading-6 text-pretty text-ink/70">
            {summary.warnings.map((warning, index) => <li key={`${warning}-${index}`}>{warning}</li>)}
          </ul>
        </div>
      )}
    </section>
  );
}

function SecondaryMetric({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div className="flex min-h-14 items-center justify-between gap-4 bg-sheet px-4 py-3">
      <dt className="text-xs text-ink/55">{label}</dt>
      <dd className="font-display text-sm font-semibold tabular-nums">
        {value}
        {unit && <span className="ml-1 text-xs font-medium text-ink/50">{unit}</span>}
      </dd>
    </div>
  );
}

function ZoneDistribution({
  title,
  recordedSeconds,
  zones,
  barClass,
}: {
  title: string;
  recordedSeconds: number;
  zones: ActivitySummary["heartRateZones"]["zones"];
  barClass: string;
}) {
  return (
    <div className="border border-ink/20 bg-sheet p-4 sm:p-5">
      <div className="flex items-end justify-between gap-4">
        <h4 className="font-display text-sm font-semibold">{title}</h4>
        <span className="text-xs tabular-nums text-ink/50">{formatDuration(recordedSeconds)} recorded</span>
      </div>
      <div className="mt-4 grid gap-3">
        {zones.map((zone) => {
          const percent = Math.max(0, Math.min(100, zone.percent));
          return (
            <div key={zone.id}>
              <div className="flex items-center justify-between gap-3 text-xs">
                <span className="min-w-0 text-pretty text-ink/65">{zone.label}</span>
                <span className="shrink-0 tabular-nums">{percent.toFixed(1)}% · {formatDuration(zone.seconds)}</span>
              </div>
              <div
                role="meter"
                aria-label={`${zone.label} ${percent.toFixed(1)} เปอร์เซ็นต์`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                className="mt-1.5 h-2 bg-fog"
              >
                <div className={cn("h-full", barClass)} style={{ width: `${percent}%` }} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function AnalysisBreakdown({ summary }: { summary: ActivitySummary }) {
  const { analysis } = summary;
  const analysisMetrics = [
    {
      label: "อยู่ใน Easy HR",
      value: isFiniteNumber(analysis.easyHeartRatePercent) ? `${analysis.easyHeartRatePercent.toFixed(1)}%` : "—",
      detail: `${analysis.easyHeartRateRange.min}–${analysis.easyHeartRateRange.max} bpm`,
    },
    {
      label: "เหนือ Easy HR",
      value: isFiniteNumber(analysis.aboveEasyHeartRatePercent) ? `${analysis.aboveEasyHeartRatePercent.toFixed(1)}%` : "—",
      detail: formatDuration(analysis.aboveEasyHeartRateSeconds),
    },
    {
      label: "HR drift",
      value: analysis.heartRateDrift ? `${analysis.heartRateDrift.percent.toFixed(1)}%` : "—",
      detail: analysis.heartRateDrift ? `เทียบ ${analysis.heartRateDrift.basis}` : "ข้อมูลไม่พอหรือไม่ comparable",
    },
    {
      label: "Edwards HR load",
      value: formatDecimal(analysis.edwards.load, 1),
      detail: `อิง HRmax ${analysis.edwards.hrMax}`,
    },
  ];

  return (
    <section aria-labelledby="activity-analysis-heading" className="border border-ink bg-fog/45 p-5 sm:p-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="font-display text-xs font-semibold uppercase text-coral">Training analysis</p>
          <h3 id="activity-analysis-heading" className="mt-1 font-display text-xl font-semibold text-balance">
            Effort เทียบ Threshold ปัจจุบัน
          </h3>
        </div>
        <p className="text-xs text-pretty text-ink/50">
          LTHR {summary.heartRateZones.threshold} · LT Power {summary.powerZones.threshold} W
        </p>
      </div>

      <dl className="mt-5 grid grid-cols-2 gap-px border border-ink/20 bg-ink/20 lg:grid-cols-4">
        {analysisMetrics.map((metric) => (
          <div key={metric.label} className="min-w-0 bg-sheet p-4">
            <dt className="text-xs text-ink/50">{metric.label}</dt>
            <dd className="mt-2 font-display text-xl font-semibold tabular-nums">{metric.value}</dd>
            <p className="mt-1 text-xs text-pretty text-ink/45">{metric.detail}</p>
          </div>
        ))}
      </dl>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <ZoneDistribution
          title="Heart-rate zones · LTHR"
          recordedSeconds={summary.heartRateZones.recordedSeconds}
          zones={summary.heartRateZones.zones}
          barClass="bg-coral"
        />
        {summary.powerZones.recordedSeconds > 0 ? (
          <ZoneDistribution
            title="Power zones · LT Power"
            recordedSeconds={summary.powerZones.recordedSeconds}
            zones={summary.powerZones.zones}
            barClass="bg-moss"
          />
        ) : (
          <div className="grid min-h-40 place-items-center border border-ink/20 bg-sheet p-5 text-center">
            <div>
              <Zap aria-hidden="true" className="mx-auto size-5 text-ink/35" />
              <p className="mt-3 text-sm font-medium">ไม่พบ Running Power ในกิจกรรมนี้</p>
              <p className="mt-1 text-xs text-pretty text-ink/50">HR analysis ยังใช้งานได้ตามปกติ</p>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function SessionMatcher({
  activity,
  plannedSessions,
  proposedSessionId,
  busy,
  onSelect,
  onConfirm,
  onUnlink,
}: {
  activity: ActivityRecord;
  plannedSessions: readonly ActivityPlannedSession[];
  proposedSessionId: string;
  busy: boolean;
  onSelect: (sessionId: string) => void;
  onConfirm: () => void;
  onUnlink: () => void;
}) {
  const selectId = useId();
  const confidence = normalizedConfidence(activity.matchConfidence);
  const activityDate = activity.summary?.activityDate;
  const sameDateSessions = activityDate
    ? plannedSessions.filter((session) => session.plannedFor === activityDate)
    : [];
  const linkedHistoricalSession = activity.linkedSessionId
    && !sameDateSessions.some((session) => session.id === activity.linkedSessionId)
    && activityDate
    ? {
        id: activity.linkedSessionId,
        plannedFor: activityDate,
        title: `Historical ${activity.linkedSessionId.split(":").at(-1) ?? "activity"}`,
        kind: activity.linkedSessionId.split(":").at(-1) ?? null,
        detail: "รายการย้อนหลังที่ยืนยันไว้ก่อนเริ่มแผนปัจจุบัน",
      }
    : null;
  const sessionOptions = linkedHistoricalSession
    ? [linkedHistoricalSession, ...sameDateSessions]
    : sameDateSessions;
  const selectedSession = sessionOptions.find((session) => session.id === proposedSessionId);
  const suggestionPending = Boolean(activity.suggestedSessionId && !activity.linkedSessionId);
  const changed = proposedSessionId !== (activity.linkedSessionId ?? "");

  return (
    <section aria-labelledby="session-match-heading" className="border border-ink bg-fog/45 p-5 sm:p-6">
      <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
        <div className="max-w-xl">
          <div className="flex items-center gap-2">
            {activity.linkedSessionId ? <CalendarCheck aria-hidden="true" className="size-5 text-moss" /> : <Link2 aria-hidden="true" className="size-5 text-coral" />}
            <h3 id="session-match-heading" className="font-display text-lg font-semibold text-balance">
              {activity.linkedSessionId ? "จับคู่กับตารางแล้ว" : "กิจกรรมนี้อยู่ใน session ไหน?"}
            </h3>
          </div>
          <p className="mt-2 text-sm leading-6 text-pretty text-ink/60">
            {activity.linkedSessionId
              ? "ข้อมูลจากกิจกรรมนี้จะถูกใช้เทียบเป้าหมายของ session ที่ยืนยันไว้"
              : "เลือก session ที่วางไว้ หรือยืนยันว่าเป็นกิจกรรมเพิ่มเติม ระบบรองรับหลายกิจกรรมในวันเดียวกัน"}
          </p>
          {suggestionPending && (
            <p className="mt-3 inline-flex items-center gap-2 border-l-4 border-coral bg-sheet px-3 py-2 text-sm">
              <Zap aria-hidden="true" className="size-4 shrink-0 text-coral" />
              ระบบเสนอรายการนี้{confidence !== null ? ` · มั่นใจ ${Math.round(confidence)}%` : ""}
            </p>
          )}
          {activity.linkedSessionId && activity.linkSource === "auto" && activity.matchReason && (
            <p className="mt-3 text-xs leading-5 text-pretty text-ink/50">
              {activity.matchReason}
            </p>
          )}
        </div>
        {activity.linkedSessionId && (
          <div className="grid justify-items-start gap-2 md:justify-items-end">
            <span className="inline-flex min-h-8 items-center gap-1.5 self-start bg-moss px-3 text-xs font-medium text-sheet">
              <Check aria-hidden="true" className="size-4" />
              {activity.linkSource === "auto"
                ? `จับคู่อัตโนมัติ${confidence !== null ? ` · ${Math.round(confidence)}%` : ""}`
                : "ยืนยันแล้ว"}
            </span>
            {activity.linkSource === "auto" && (
              <button
                type="button"
                onClick={onUnlink}
                disabled={busy}
                className="min-h-11 text-xs font-semibold underline decoration-ink/30 underline-offset-4 outline-none hover:decoration-ink focus-visible:ring-2 focus-visible:ring-coral disabled:cursor-not-allowed disabled:opacity-60"
              >
                ยกเลิกการจับคู่อัตโนมัติ
              </button>
            )}
          </div>
        )}
      </div>

      <div className="mt-5 grid gap-3 md:grid-cols-[minmax(0,1fr)_auto] md:items-end">
        <div>
          <label htmlFor={selectId} className="mb-2 block text-sm font-medium text-ink">
            จับคู่กับตาราง
          </label>
          <select
            id={selectId}
            value={proposedSessionId}
            onChange={(event) => onSelect(event.currentTarget.value)}
            disabled={busy}
            className="min-h-12 w-full border border-ink/30 bg-sheet px-3 text-base text-ink outline-none focus:border-ink focus:ring-2 focus:ring-coral disabled:cursor-not-allowed disabled:opacity-60"
          >
            <option value="">ไม่ผูกกับ session · กิจกรรมเพิ่มเติม</option>
            {sessionOptions.map((session) => (
              <option key={session.id} value={session.id}>
                {formatSessionDate(session.plannedFor)} · {session.title}
              </option>
            ))}
          </select>
          {selectedSession?.detail && <p className="mt-2 text-xs leading-5 text-pretty text-ink/55">{selectedSession.detail}</p>}
        </div>
        <button
          type="button"
          onClick={onConfirm}
          disabled={busy || (!changed && Boolean(activity.linkedSessionId))}
          className={primaryButtonClass}
        >
          {busy ? <Hourglass aria-hidden="true" className="size-5" /> : proposedSessionId ? <CalendarCheck aria-hidden="true" className="size-5" /> : <Unlink aria-hidden="true" className="size-5" />}
          {busy ? "กำลังบันทึก…" : proposedSessionId ? (activity.linkedSessionId ? "อัปเดตการจับคู่" : "ยืนยันการจับคู่") : "ยืนยันเป็นกิจกรรมเพิ่มเติม"}
        </button>
      </div>
    </section>
  );
}

function FeedbackPanel({ feedback }: { feedback: ActivityFeedback | null | undefined }) {
  if (!feedback) {
    return (
      <section aria-labelledby="feedback-heading" className="border border-ink/20 bg-sheet p-5 sm:p-6">
        <h3 id="feedback-heading" className="font-display text-xl font-semibold text-balance">Training feedback</h3>
        <p className="mt-3 text-sm leading-6 text-pretty text-ink/60">
          อ่าน metrics สำเร็จแล้ว แต่ยังไม่มีข้อสรุปจากกฎการฝึก กด Sync หรือวิเคราะห์อีกครั้งเมื่อมีข้อมูลเพิ่ม
        </p>
      </section>
    );
  }

  return (
    <section aria-labelledby="feedback-heading" className="border border-ink bg-ink p-5 text-sheet sm:p-7">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="max-w-2xl">
          <p className="font-display text-xs font-semibold uppercase text-coral">Adaptive Coach · session analysis</p>
          <h3 id="feedback-heading" className="mt-2 font-display text-2xl font-semibold text-balance">{feedback.title}</h3>
          <p className="mt-3 text-sm leading-6 text-pretty text-sheet/70">{feedback.body}</p>
        </div>
        <div className="grid justify-items-start gap-2 sm:justify-items-end">
          <span className="border border-coral bg-coral px-3 py-2 text-xs font-semibold text-ink">{feedback.label}</span>
          <span className="text-xs tabular-nums text-sheet/55">confidence {Math.round(feedback.confidence)}%</span>
        </div>
      </div>

      <div className="mt-6 border-l-4 border-coral bg-sheet px-4 py-3 text-ink">
        <p className="text-xs font-medium text-ink/55">ทำอะไรต่อ</p>
        <p className="mt-1 text-sm font-medium leading-6 text-pretty">{feedback.action}</p>
      </div>
    </section>
  );
}

function formatPlanPrescription(value: SessionPrescription) {
  if (value.execution === "skip") return "พัก / ข้าม session";
  const duration = value.durationRangeMinutes
    ? `${value.durationRangeMinutes[0]}–${value.durationRangeMinutes[1]} นาที`
    : value.durationMinutes
      ? `${value.durationMinutes} นาที`
      : null;
  const effort = value.rpeRange ? `RPE ${value.rpeRange[0]}–${value.rpeRange[1]}` : null;
  return [duration, effort].filter(Boolean).join(" · ") || "คง prescription เดิม";
}

function PlanImpactPanel({
  activity,
  proposal,
  onOpenPlan,
}: {
  activity: ActivityRecord;
  proposal: AdaptivePlanProposal | null | undefined;
  onOpenPlan?: () => void;
}) {
  const included = Boolean(proposal?.sourceActivityIds.includes(activity.id));
  const changes = included ? proposal?.changes ?? [] : [];

  if (!included) {
    return (
      <section aria-labelledby="plan-impact-heading" className="border border-ink/20 bg-sheet p-5 sm:p-6">
        <p className="font-display text-xs font-semibold uppercase text-ink/45">Adaptive Coach · plan impact</p>
        <h3 id="plan-impact-heading" className="mt-1 font-display text-xl font-semibold text-balance">
          วิเคราะห์กิจกรรมแล้ว แต่ยังไม่ใช้เปลี่ยนสัปดาห์นี้
        </h3>
        <p className="mt-2 text-sm leading-6 text-pretty text-ink/60">
          กิจกรรมนี้ยังอยู่ในคลังประวัติและเปิดดูผลวิเคราะห์ได้ แต่อาจอยู่นอกช่วงข้อมูลสด ใช้ Threshold รุ่นเก่า
          หรือยังต้องจับคู่ session ให้ถูกก่อน ระบบจึงไม่อ้างว่ารายการนี้เปลี่ยนตาราง
        </p>
      </section>
    );
  }

  return (
    <section aria-labelledby="plan-impact-heading" className="border border-ink bg-moss p-5 text-sheet sm:p-6">
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
        <div>
          <p className="font-display text-xs font-semibold uppercase text-sheet/60">Adaptive Coach · evidence window</p>
          <h3 id="plan-impact-heading" className="mt-1 font-display text-xl font-semibold text-balance">
            {changes.length > 0
              ? `หลักฐานรวมล่าสุดเสนอปรับ ${changes.length} session`
              : "กิจกรรมนี้เข้าโมเดลแล้ว และแผนยังเดิม"}
          </h3>
          <p className="mt-2 text-sm leading-6 text-pretty text-sheet/75">
            กิจกรรมนี้อยู่ในชุดข้อมูลที่ระบบตรวจร่วมกับ Morning Readiness และ post-run check-in
            ข้อเสนอด้านล่างอาจเกิดจากสัญญาณเดียวหรือหลายรายการร่วมกัน และจะไม่ถูกใช้เงียบ ๆ
          </p>
        </div>
        <span className="w-fit border border-sheet/30 px-3 py-2 text-xs tabular-nums">
          Confidence {proposal?.confidence ?? 0}%
        </span>
      </div>

      {changes.length > 0 ? (
        <ul className="mt-5 grid gap-px bg-sheet/25">
          {changes.map((change) => (
            <li key={change.sessionId} className="grid gap-2 bg-ink/25 p-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
              <div>
                <p className="text-sm font-semibold">{formatSessionDate(change.plannedFor)} · {change.title}</p>
                <p className="mt-1 text-xs text-sheet/65">
                  {formatPlanPrescription(change.before)} → {formatPlanPrescription(change.after)}
                </p>
              </div>
              <span className="w-fit border border-sheet/25 px-2 py-1 text-xs uppercase">{change.decision}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-5 border-l-4 border-coral bg-sheet px-4 py-3 text-sm text-ink">
          {proposal?.missingInputs[0] ?? "ยังไม่มีหลักฐานซ้ำมากพอให้เพิ่มโหลดอย่างปลอดภัย"}
        </p>
      )}

      {onOpenPlan && (
        <button
          type="button"
          onClick={onOpenPlan}
          className={cn(secondaryButtonClass, "mt-5 border-sheet bg-transparent text-sheet hover:bg-sheet hover:text-ink")}
        >
          <CalendarCheck aria-hidden="true" className="size-5" />
          เปิดแผนเพื่อดูเหตุผลและตัดสินใจ
        </button>
      )}
    </section>
  );
}

function DuplicateNotice() {
  return (
    <section aria-labelledby="duplicate-activity-heading" className="border border-ink bg-fog/60 p-5 sm:p-6">
      <div className="flex items-start gap-4">
        <div className="grid size-11 shrink-0 place-items-center bg-ink text-sheet">
          <CopyCheck aria-hidden="true" className="size-5" />
        </div>
        <div>
          <h3 id="duplicate-activity-heading" className="font-display text-lg font-semibold text-balance">
            กิจกรรมนี้ซ้ำกับข้อมูลอีกแหล่ง
          </h3>
          <p className="mt-2 text-sm leading-6 text-pretty text-ink/65">
            แสดงข้อมูลให้ตรวจสอบได้ แต่ระบบจะไม่จับคู่ session สร้าง feedback หรือนับ training load ซ้ำกับกิจกรรมต้นฉบับ
          </p>
        </div>
      </div>
    </section>
  );
}

function LapBreakdown({ laps }: { laps: readonly ActivityLap[] }) {
  return (
    <section aria-labelledby="laps-heading">
      <div className="flex items-end justify-between gap-4">
        <div>
          <p className="font-display text-xs font-semibold uppercase text-coral">Splits</p>
          <h3 id="laps-heading" className="mt-1 font-display text-xl font-semibold text-balance">รายละเอียดแต่ละ Lap</h3>
        </div>
        <span className="text-sm tabular-nums text-ink/50">{laps.length} laps</span>
      </div>

      {laps.length === 0 ? (
        <div className="mt-4 border-y border-ink/20 py-8 text-center">
          <p className="text-sm font-medium">ไฟล์นี้ไม่มี Lap breakdown</p>
          <p className="mt-1 text-xs text-ink/50">Summary หลักยังถูกใช้วิเคราะห์ได้ตามปกติ</p>
        </div>
      ) : (
        <>
          <div className="mt-4 grid gap-3 md:hidden">
            {laps.map((lap) => (
              <article key={lap.index} className="border border-ink/20 bg-sheet p-4">
                <div className="flex items-center justify-between gap-4">
                  <h4 className="font-display text-base font-semibold">Lap {lap.index}</h4>
                  <span className="font-display text-lg font-semibold tabular-nums">{formatPace(lap.averagePaceSecondsPerKm)}<span className="ml-1 text-xs text-ink/50">/กม.</span></span>
                </div>
                <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 border-t border-ink/15 pt-3 text-sm">
                  <LapMetric label="ระยะ" value={`${formatDecimal(isFiniteNumber(lap.distanceMeters) ? lap.distanceMeters / 1000 : null, 2)} กม.`} />
                  <LapMetric label="เวลา" value={formatDuration(lap.durationSeconds)} />
                  <LapMetric label="HR เฉลี่ย / Max" value={`${formatInteger(lap.averageHeartRate)} / ${formatInteger(lap.maximumHeartRate)}`} />
                  <LapMetric label="Power" value={`${formatInteger(lap.averagePower)} W`} />
                </dl>
              </article>
            ))}
          </div>

          <div className="mt-4 hidden overflow-x-auto border border-ink md:block">
            <table className="w-full min-w-[42rem] border-collapse text-left text-sm">
              <thead className="bg-ink text-sheet">
                <tr>
                  <th scope="col" className="px-4 py-3 font-medium">Lap</th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">ระยะ</th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">เวลา</th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">เพซ</th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">HR avg / max</th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">Power</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink/15">
                {laps.map((lap) => (
                  <tr key={lap.index} className="bg-sheet">
                    <th scope="row" className="px-4 py-3 font-medium">Lap {lap.index}</th>
                    <td className="px-4 py-3 text-right tabular-nums">{formatDecimal(isFiniteNumber(lap.distanceMeters) ? lap.distanceMeters / 1000 : null, 2)} กม.</td>
                    <td className="px-4 py-3 text-right tabular-nums">{formatDuration(lap.durationSeconds)}</td>
                    <td className="px-4 py-3 text-right font-medium tabular-nums">{formatPace(lap.averagePaceSecondsPerKm)} /กม.</td>
                    <td className="px-4 py-3 text-right tabular-nums">{formatInteger(lap.averageHeartRate)} / {formatInteger(lap.maximumHeartRate)}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{formatInteger(lap.averagePower)} W</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

function LapMetric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-ink/50">{label}</dt>
      <dd className="mt-0.5 font-medium tabular-nums">{value}</dd>
    </div>
  );
}

function PendingActivity({
  activity,
  status,
  activelyProcessing,
  busy,
  onProcess,
  onRetry,
}: {
  activity: ActivityRecord;
  status: ActivityProcessingStatus;
  activelyProcessing: boolean;
  busy: boolean;
  onProcess: () => void;
  onRetry: () => void;
}) {
  const presentation = statusPresentation[status];
  const StatusIcon = presentation.icon;

  if (status === "processing" && activelyProcessing) {
    return (
      <div role="status" aria-live="polite" className="border border-ink bg-sheet p-5 sm:p-8">
        <div className="flex items-start gap-4">
          <div className="grid size-12 shrink-0 place-items-center bg-ink text-sheet">
            <Hourglass aria-hidden="true" className="size-5" />
          </div>
          <div>
            <h3 className="font-display text-xl font-semibold text-balance">กำลังอ่านทุก record ในไฟล์</h3>
            <p className="mt-2 text-sm leading-6 text-pretty text-ink/60">
              กำลังคำนวณ summary, laps และสัญญาณฝึกซ้อม หน้านี้จะแสดงผลเมื่อ backend ส่งสถานะ ready
            </p>
          </div>
        </div>
        <div className="mt-7 grid grid-cols-2 gap-px bg-ink/20 md:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((item) => (
            <div key={item} className="h-24 bg-fog/70 p-4">
              <div className="h-3 w-16 bg-sheet" />
              <div className="mt-4 h-6 w-20 bg-sheet" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (status === "processing") {
    return (
      <div role="status" className="border border-ink bg-sheet p-5 sm:p-8">
        <div className="flex items-start gap-4">
          <div className="grid size-12 shrink-0 place-items-center bg-fog">
            <Hourglass aria-hidden="true" className="size-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="font-display text-xl font-semibold text-balance">งานวิเคราะห์เดิมยังไม่ส่งผลกลับมา</h3>
            <p className="mt-2 text-sm leading-6 text-pretty text-ink/60">
              ระบบจะลองทำต่ออัตโนมัติเมื่อ lease หมดอายุ หรือกดลองใหม่เพื่อตรวจสถานะตอนนี้ได้
            </p>
            <button type="button" onClick={onRetry} disabled={busy} className={cn(secondaryButtonClass, "mt-5")}>
              <RotateCcw aria-hidden="true" className="size-5" />
              ตรวจสถานะและลองใหม่
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (status === "failed") {
    return (
      <div role="alert" className="border border-coral bg-coral/10 p-5 sm:p-8">
        <div className="flex items-start gap-4">
          <div className="grid size-12 shrink-0 place-items-center bg-coral text-ink">
            <AlertTriangle aria-hidden="true" className="size-6" />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="font-display text-xl font-semibold text-balance">
              {activity.source === "strava"
                ? "ซิงก์กิจกรรมนี้ไม่สำเร็จ แต่ข้อมูลยังอยู่ที่ Strava"
                : "อ่านไฟล์ไม่สำเร็จ แต่ไฟล์ต้นฉบับยังอยู่"}
            </h3>
            <p className="mt-2 break-words text-sm leading-6 text-pretty text-ink/70">
              {activity.parseError || "Parser ไม่สามารถอ่านโครงสร้างกิจกรรมนี้ได้ ลองประมวลผลใหม่อีกครั้ง"}
            </p>
            <button type="button" onClick={onRetry} disabled={busy} className={cn(primaryButtonClass, "mt-5")}>
              {busy ? <Hourglass aria-hidden="true" className="size-5" /> : <RotateCcw aria-hidden="true" className="size-5" />}
              {busy
                ? "กำลังลองใหม่…"
                : activity.source === "strava"
                  ? "Sync Strava ใหม่"
                  : "ลองวิเคราะห์ไฟล์นี้ใหม่"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="border border-ink bg-sheet p-5 sm:p-8">
      <div className="flex items-start gap-4">
        <div className="grid size-12 shrink-0 place-items-center bg-fog">
          <StatusIcon aria-hidden="true" className="size-6" />
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="font-display text-xl font-semibold text-balance">ไฟล์เข้าระบบแล้ว ขั้นต่อไปคืออ่านข้อมูล</h3>
          <p className="mt-2 text-sm leading-6 text-pretty text-ink/60">{presentation.detail}</p>
          <button type="button" onClick={onProcess} disabled={busy} className={cn(primaryButtonClass, "mt-5")}>
            {busy ? <Hourglass aria-hidden="true" className="size-5" /> : <FileBarChart aria-hidden="true" className="size-5" />}
            {busy ? "กำลังเริ่มวิเคราะห์…" : "วิเคราะห์กิจกรรมตอนนี้"}
          </button>
        </div>
      </div>
    </div>
  );
}

function ActivityDetail({
  activity,
  status,
  plannedSessions,
  proposedSessionId,
  pendingAction,
  activelyProcessing,
  onProposedSessionChange,
  onProcess,
  onRetry,
  onConfirmSession,
  onUnlinkSession,
  adaptiveProposal,
  onOpenPlan,
}: {
  activity: ActivityRecord;
  status: ActivityProcessingStatus;
  plannedSessions: readonly ActivityPlannedSession[];
  proposedSessionId: string;
  pendingAction: string | null;
  activelyProcessing: boolean;
  onProposedSessionChange: (sessionId: string) => void;
  onProcess: () => void;
  onRetry: () => void;
  onConfirmSession: () => void;
  onUnlinkSession: () => void;
  adaptiveProposal?: AdaptivePlanProposal | null;
  onOpenPlan?: () => void;
}) {
  const startedAt = activity.summary?.startTime;
  const statusInfo = statusPresentation[status];

  return (
    <article aria-labelledby="activity-detail-heading" aria-busy={status === "processing"} className="min-w-0">
      <header className="border border-ink bg-sheet p-5 sm:p-7">
        <div className="flex flex-col gap-5 md:flex-row md:items-start md:justify-between">
          <div className="min-w-0">
            <p className="font-display text-xs font-semibold uppercase text-coral">Activity detail</p>
            <h2 id="activity-detail-heading" className="mt-2 break-all font-display text-2xl font-semibold text-balance sm:text-3xl">
              {activity.name}
            </h2>
            <p className="mt-3 text-sm tabular-nums text-ink/55">
              {startedAt ? `เริ่ม ${formatDateTime(startedAt)}` : `อัปโหลด ${formatDateTime(activity.uploadedAt)}`}
              {" · "}
              {activity.source === "strava"
                ? `Strava${activity.externalActivityId ? ` · #${activity.externalActivityId}` : ""}`
                : `${formatFileSize(activity.size)}${activity.fileType ? ` · ${activity.fileType.toUpperCase()}` : ""}`}
            </p>
          </div>
          <ActivityStatusBadge status={status} />
        </div>
        <p className="mt-4 flex items-start gap-2 border-t border-ink/15 pt-4 text-sm leading-6 text-pretty text-ink/60">
          <statusInfo.icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          {statusInfo.detail}
        </p>
      </header>

      <div className="mt-5 grid gap-5">
        {status !== "ready" ? (
          <PendingActivity
            activity={activity}
            status={status}
            activelyProcessing={activelyProcessing}
            busy={pendingAction !== null}
            onProcess={onProcess}
            onRetry={onRetry}
          />
        ) : activity.summary ? (
          <>
            {activity.reanalysisLastError && (
              <div role="alert" className="border-l-4 border-coral bg-coral/10 px-4 py-3 text-sm leading-6 text-pretty text-ink">
                ระบบยังใช้ผลวิเคราะห์รุ่นล่าสุดที่สำเร็จอยู่ จึงไม่ทำข้อมูลเดิมหาย
                แต่การคำนวณรอบใหม่ยังไม่สำเร็จ
                {activity.reanalysisAttemptCount
                  ? ` · ลองแล้ว ${activity.reanalysisAttemptCount}/5 ครั้ง`
                  : ""}
              </div>
            )}
            <SummaryMetrics summary={activity.summary} />
            {activity.duplicateOfFileId ? (
              <DuplicateNotice />
            ) : (
              <>
                <AnalysisBreakdown summary={activity.summary} />
                <SessionMatcher
                  activity={activity}
                  plannedSessions={plannedSessions}
                  proposedSessionId={proposedSessionId}
                  busy={pendingAction === "link"}
                  onSelect={onProposedSessionChange}
                  onConfirm={onConfirmSession}
                  onUnlink={onUnlinkSession}
                />
                <FeedbackPanel feedback={activity.feedback} />
                <PlanImpactPanel
                  activity={activity}
                  proposal={adaptiveProposal}
                  onOpenPlan={onOpenPlan}
                />
              </>
            )}
            <LapBreakdown laps={activity.summary.laps} />
          </>
        ) : (
          <div role="alert" className="border border-coral bg-coral/10 p-5 sm:p-7">
            <h3 className="font-display text-xl font-semibold text-balance">สถานะพร้อม แต่ไม่พบ Summary</h3>
            <p className="mt-2 text-sm leading-6 text-pretty text-ink/65">
              ข้อมูลไม่สมบูรณ์และยังไม่ควรถูกใช้ปรับตาราง กรุณาประมวลผลไฟล์นี้ใหม่
            </p>
            <button type="button" onClick={onRetry} disabled={pendingAction !== null} className={cn(primaryButtonClass, "mt-5")}>
              <RotateCcw aria-hidden="true" className="size-5" />
              ประมวลผลใหม่
            </button>
          </div>
        )}
      </div>
    </article>
  );
}

export function ActivityCenter({
  activities,
  plannedSessions,
  processingIds = [],
  selectedActivityId: controlledSelectedActivityId,
  loading = false,
  error = "",
  cloudEnabled = true,
  adaptiveProposal,
  onSelectActivity,
  onOpenPlan,
  onUpload,
  onProcess,
  onLinkSession,
  onRetry,
}: ActivityCenterProps) {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [internalSelectedActivityId, setInternalSelectedActivityId] = useState<string | null>(null);
  const [proposedSessions, setProposedSessions] = useState<Record<string, string>>({});
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [localError, setLocalError] = useState("");

  const fallbackActivity = activities[0];
  const requestedSelectedId = controlledSelectedActivityId ?? internalSelectedActivityId;
  const selectedActivity = activities.find((activity) => activity.id === requestedSelectedId) ?? fallbackActivity;
  const selectedStatus = selectedActivity ? resolveStatus(selectedActivity, processingIds) : null;
  const selectedActivelyProcessing = selectedActivity
    ? processingIds.includes(selectedActivity.id)
    : false;
  const proposedSessionId = selectedActivity
    ? proposedSessions[selectedActivity.id] ?? selectedActivity.linkedSessionId ?? selectedActivity.suggestedSessionId ?? ""
    : "";
  const visibleError = localError || error;
  const analyzedCount = activities.filter((activity) => activity.status === "ready").length;
  const archivePendingCount = activities.filter(
    (activity) =>
      activity.status === "uploaded"
      || activity.status === "processing"
      || processingIds.includes(activity.id),
  ).length;
  const archiveFailedCount = activities.filter(
    (activity) => activity.status === "failed" || Boolean(activity.reanalysisLastError),
  ).length;
  const archiveComplete = activities.length > 0
    && archivePendingCount === 0
    && archiveFailedCount === 0;
  const matchedCount = activities.filter(
    (activity) =>
      activity.status === "ready"
      && Boolean(activity.summary)
      && Boolean(activity.linkedSessionId)
      && !activity.duplicateOfFileId,
  ).length;
  const coachEvidenceCount = adaptiveProposal?.sourceActivityIds.filter(
    (activityId) => activities.some(
      (activity) => activity.id === activityId && !activity.duplicateOfFileId,
    ),
  ).length ?? 0;

  function handleSelectActivity(activityId: string) {
    setInternalSelectedActivityId(activityId);
    setLocalError("");
    onSelectActivity?.(activityId);
  }

  async function handleFiles(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    if (files.length === 0) return;

    const accepted = files.filter((file) => /\.(fit|gpx|tcx)$/i.test(file.name));
    if (accepted.length !== files.length) {
      setLocalError("รองรับเฉพาะไฟล์ FIT, GPX และ TCX");
      return;
    }

    setPendingAction("upload");
    setLocalError("");
    try {
      await onUpload(accepted);
    } catch (nextError) {
      setLocalError(nextError instanceof Error ? nextError.message : "อัปโหลดกิจกรรมไม่สำเร็จ");
    } finally {
      setPendingAction(null);
    }
  }

  async function runActivityAction(action: string, callback: () => void | Promise<void>) {
    setPendingAction(action);
    setLocalError("");
    try {
      await callback();
    } catch (nextError) {
      setLocalError(nextError instanceof Error ? nextError.message : "ดำเนินการไม่สำเร็จ กรุณาลองใหม่");
    } finally {
      setPendingAction(null);
    }
  }

  function openFilePicker() {
    inputRef.current?.click();
  }

  return (
    <div className="paper-grid px-5 py-6 sm:px-8 lg:px-10 lg:py-8">
      <div className="mx-auto max-w-7xl">
        <header className="mb-6 flex flex-col gap-5 border-b border-ink/25 pb-6 md:flex-row md:items-end md:justify-between">
          <div className="max-w-3xl">
            <p className="font-display text-xs font-semibold uppercase text-coral">Activity center</p>
            <h2 className="mt-2 font-display text-3xl font-semibold text-balance sm:text-4xl">
              จากกิจกรรมจริง สู่แผนที่ปรับตามคุณ
            </h2>
            <p className="mt-3 text-sm leading-6 text-pretty text-ink/60 sm:text-base">
              ไม่ว่าจะมาจาก Strava หรือไฟล์ ระบบจะอ่าน metrics จับคู่ session และสร้าง feedback จากข้อมูลจริง
            </p>
          </div>
          <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center">
            <span className="text-xs text-ink/50">
              {cloudEnabled ? "Private cloud · Strava + FIT / GPX / TCX" : "Preview mode · ไม่บันทึกถาวร"}
            </span>
            <input
              ref={inputRef}
              id={inputId}
              type="file"
              aria-label="เลือกไฟล์กิจกรรม"
              tabIndex={-1}
              accept=".fit,.gpx,.tcx"
              multiple
              className="sr-only"
              onChange={(event) => void handleFiles(event)}
              disabled={pendingAction === "upload"}
            />
            <button type="button" onClick={openFilePicker} disabled={pendingAction === "upload"} className={secondaryButtonClass}>
              {pendingAction === "upload" ? <Hourglass aria-hidden="true" className="size-5" /> : <Upload aria-hidden="true" className="size-5" />}
              {pendingAction === "upload" ? "กำลังอัปโหลด…" : "เพิ่มไฟล์กิจกรรม"}
            </button>
          </div>
        </header>

        {visibleError && (
          <div role="alert" className="mb-5 border-l-4 border-coral bg-coral/10 px-4 py-3 text-sm leading-6 text-pretty text-ink">
            {visibleError}
          </div>
        )}

        {loading ? (
          <LoadingState />
        ) : activities.length === 0 ? (
          <EmptyState onUpload={openFilePicker} />
        ) : selectedActivity && selectedStatus ? (
          <>
            <section
              aria-live="polite"
              className={cn(
                "mb-5 grid gap-3 border p-4 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-center sm:p-5",
                archiveFailedCount > 0
                  ? "border-coral bg-coral/10"
                  : archiveComplete
                    ? "border-moss bg-moss text-sheet"
                    : "border-ink bg-sheet",
              )}
            >
              <div
                className={cn(
                  "grid size-10 place-items-center",
                  archiveComplete ? "bg-sheet text-moss" : "bg-ink text-sheet",
                )}
              >
                <Database aria-hidden="true" className="size-5" />
              </div>
              <div>
                <h3 className="font-display text-base font-semibold text-balance">
                  {archiveComplete
                    ? "วิเคราะห์คลังกิจกรรมเดิมครบแล้ว"
                    : archiveFailedCount > 0
                      ? `มี ${archiveFailedCount} กิจกรรมที่ต้องตรวจซ้ำ`
                      : `กำลังวิเคราะห์ข้อมูลเดิมอีก ${archivePendingCount} กิจกรรม`}
                </h3>
                <p
                  className={cn(
                    "mt-1 text-sm leading-6 text-pretty",
                    archiveComplete ? "text-sheet/70" : "text-ink/60",
                  )}
                >
                  ข้อมูลเดิมจะถูกอ่านจาก Private cloud อัตโนมัติ ไม่ต้องอัปโหลดซ้ำ
                </p>
              </div>
              <dl className="grid grid-cols-2 gap-2 text-xs tabular-nums">
                <div
                  className={cn(
                    "min-w-24 border px-3 py-2",
                    archiveComplete ? "border-sheet/30" : "border-ink/20",
                  )}
                >
                  <dt className={archiveComplete ? "text-sheet/60" : "text-ink/50"}>Matched</dt>
                  <dd className="mt-1 font-semibold">{matchedCount}/{analyzedCount}</dd>
                </div>
                <div
                  className={cn(
                    "min-w-24 border px-3 py-2",
                    archiveComplete ? "border-sheet/30" : "border-ink/20",
                  )}
                >
                  <dt className={archiveComplete ? "text-sheet/60" : "text-ink/50"}>Coach ใช้</dt>
                  <dd className="mt-1 font-semibold">{coachEvidenceCount}</dd>
                </div>
              </dl>
            </section>
            <div className="grid gap-5 xl:grid-cols-[19rem_minmax(0,1fr)]">
              <ActivityList
                activities={activities}
                processingIds={processingIds}
                selectedActivityId={selectedActivity.id}
                onSelect={handleSelectActivity}
              />
              <ActivityDetail
                activity={selectedActivity}
                status={selectedStatus}
                plannedSessions={plannedSessions}
                proposedSessionId={proposedSessionId}
                pendingAction={pendingAction}
                activelyProcessing={selectedActivelyProcessing}
                onProposedSessionChange={(sessionId) => {
                  setProposedSessions((current) => ({ ...current, [selectedActivity.id]: sessionId }));
                  setLocalError("");
                }}
                onProcess={() => void runActivityAction("process", () => onProcess(selectedActivity.id))}
                onRetry={() => void runActivityAction("retry", () => onRetry(selectedActivity.id))}
                onConfirmSession={() => void runActivityAction("link", async () => {
                  await onLinkSession(selectedActivity.id, proposedSessionId || null);
                  setProposedSessions((current) => {
                    const next = { ...current };
                    delete next[selectedActivity.id];
                    return next;
                  });
                })}
                onUnlinkSession={() => void runActivityAction("link", async () => {
                  await onLinkSession(selectedActivity.id, null);
                  setProposedSessions((current) => {
                    const next = { ...current };
                    delete next[selectedActivity.id];
                    return next;
                  });
                })}
                adaptiveProposal={adaptiveProposal}
                onOpenPlan={onOpenPlan}
              />
            </div>
          </>
        ) : (
          <div role="alert" className="border border-coral bg-coral/10 p-5 text-sm text-ink">
            ไม่พบกิจกรรมที่เลือก กรุณาเลือกรายการใหม่
          </div>
        )}
      </div>
    </div>
  );
}
