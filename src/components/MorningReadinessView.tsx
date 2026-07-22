import * as AlertDialog from "@radix-ui/react-alert-dialog";
import {
  Activity,
  AlertTriangle,
  CalendarDays,
  Check,
  ClipboardCheck,
  CloudOff,
  FileImage,
  HeartPulse,
  Hourglass,
  ImageUp,
  MoonStar,
  ShieldCheck,
  Sparkles,
  Sunrise,
  X,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import { cn } from "../lib/utils";
import type { DailyReadiness, ReadinessDraft, ReadinessLabel } from "../types/readiness";

export type MorningReadinessViewProps = {
  cloudEnabled: boolean;
  latest: DailyReadiness | null;
  history: DailyReadiness[];
  loading?: boolean;
  error?: string;
  onUpload: (file: File) => Promise<ReadinessDraft>;
  onCreateManualDraft: () => ReadinessDraft | Promise<ReadinessDraft>;
  onConfirm: (draft: ReadinessDraft) => Promise<void>;
};

export type ReadinessSuggestion = {
  level: "hold" | "adjust" | "check" | "go";
  label: string;
  title: string;
  body: string;
  action: string;
  reasons: string[];
};

const inputClass =
  "min-h-11 w-full border border-ink/25 bg-sheet px-3 text-base tabular-nums text-ink outline-none placeholder:text-ink/55 focus:border-ink focus:ring-2 focus:ring-coral disabled:cursor-not-allowed disabled:bg-fog/60";

const labelText: Record<ReadinessLabel, string> = {
  poor: "ต่ำมาก",
  low: "ต่ำ",
  moderate: "ปานกลาง",
  high: "สูง",
  prime: "พร้อมมาก",
  unknown: "ยังไม่ระบุ",
};

function labelFromScore(score: number | null): ReadinessLabel {
  if (score === null) return "unknown";
  if (score >= 95) return "prime";
  if (score >= 75) return "high";
  if (score >= 50) return "moderate";
  if (score >= 25) return "low";
  return "poor";
}

function formatDate(date: string) {
  if (!date) return "ยังไม่ระบุวันที่";
  const parsed = new Date(`${date}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return date;
  return new Intl.DateTimeFormat("th-TH", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(parsed);
}

function optionalNumber(value: string) {
  if (value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function confidenceText(confidence: number | null) {
  if (confidence === null) return "ไม่พบค่าความมั่นใจ";
  const percentage = confidence <= 1 ? confidence * 100 : confidence;
  return `AI confidence ${Math.round(percentage)}%`;
}

export function getReadinessSuggestion(entry: Pick<
  ReadinessDraft,
  "readinessScore" | "energy" | "legSoreness" | "workStress" | "pain" | "illness"
>): ReadinessSuggestion {
  const reasons: string[] = [];

  if (entry.pain) reasons.push("มีอาการเจ็บที่ติ๊กไว้");
  if (entry.illness) reasons.push("มีอาการป่วยที่ติ๊กไว้");
  if (entry.readinessScore !== null && entry.readinessScore <= 24) reasons.push(`Readiness ${entry.readinessScore}/100`);

  if (entry.pain || entry.illness) {
    return {
      level: "hold",
      label: "Safety lock",
      title: "งดงานหนักวันนี้",
      body: "อาการเจ็บหรือป่วยสำคัญกว่าคะแนนจากนาฬิกา ระบบจะไม่แนะนำให้ฝืนตามแผนเดิม",
      action: "พักหรือทำ active recovery เบามาก และประเมินอาการอีกครั้ง",
      reasons,
    };
  }

  if (entry.readinessScore !== null && entry.readinessScore <= 24) {
    return {
      level: "hold",
      label: "Recovery day",
      title: "ให้ร่างกายได้ฟื้นก่อน",
      body: "คะแนนอยู่ในช่วงต่ำมาก จึงไม่ควรใช้วันนี้เป็นวันเพิ่มความเร็วหรือระยะ",
      action: "เปลี่ยนเป็นพัก เดิน หรือวิ่งฟื้นตัวสั้น ๆ ที่คุยเป็นประโยคได้",
      reasons,
    };
  }

  if (entry.readinessScore !== null && entry.readinessScore < 50) reasons.push(`Readiness ${entry.readinessScore}/100`);
  if (entry.energy <= 2) reasons.push(`พลังงาน ${entry.energy}/5`);
  if (entry.legSoreness >= 3) reasons.push(`ความล้าขา ${entry.legSoreness}/5`);
  if (entry.workStress >= 4) reasons.push(`ความเครียดงาน ${entry.workStress}/5`);

  if (reasons.length > 0) {
    return {
      level: "adjust",
      label: "ลดโหลด",
      title: "เก็บความต่อเนื่อง แต่ตัดความเสี่ยง",
      body: "มีอย่างน้อยหนึ่งสัญญาณที่ควรลดความหนัก แม้ตัวเลขอื่นจะดูพร้อมก็ตาม",
      action: "ลดเวลา 20–30% คุม Easy effort และยกเลิกช่วงเร่งถ้าฟอร์มเริ่มเสีย",
      reasons,
    };
  }

  if (entry.readinessScore === null || entry.readinessScore < 75) {
    if (entry.readinessScore !== null) reasons.push(`Readiness ${entry.readinessScore}/100`);
    else reasons.push("ยังไม่มี Readiness score");
    return {
      level: "check",
      label: "Proceed with check",
      title: "เริ่มตามแผน แล้วเช็กที่ 10 นาที",
      body: "ข้อมูลไม่ชี้ว่าต้องพัก แต่ยังไม่มากพอให้เพิ่มโหลดจากตารางเดิม",
      action: "เริ่มเบากว่าเป้าหมาย ถ้าหายใจ ขา หรือ HR ผิดปกติให้เปลี่ยนเป็น Easy",
      reasons,
    };
  }

  reasons.push(`Readiness ${entry.readinessScore}/100`);
  reasons.push(`พลังงาน ${entry.energy}/5`);
  return {
    level: "go",
    label: "พร้อมตามแผน",
    title: "ทำ session ที่วางไว้ได้",
    body: "คะแนนและ check-in ส่วนตัวสอดคล้องกัน แต่ความพร้อมวันนี้ไม่ใช่เหตุผลให้เพิ่มโหลดเอง",
    action: "ทำตามเวลาและ effort เดิม พร้อมหยุดหากมีอาการผิดปกติระหว่างซ้อม",
    reasons,
  };
}

function suggestionTone(level: ReadinessSuggestion["level"]) {
  if (level === "go") return "border-moss bg-moss text-sheet";
  if (level === "hold") return "border-coral bg-coral text-ink";
  if (level === "adjust") return "border-ink bg-ink text-sheet";
  return "border-ink/25 bg-fog text-ink";
}

export function MorningReadinessView({
  cloudEnabled,
  latest,
  history,
  loading = false,
  error = "",
  onUpload,
  onCreateManualDraft,
  onConfirm,
}: MorningReadinessViewProps) {
  const fileInputId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<ReadinessDraft | null>(null);
  const [processing, setProcessing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [localError, setLocalError] = useState("");
  const [savedMessage, setSavedMessage] = useState("");

  const visibleError = localError || error;
  const suggestion = draft ? getReadinessSuggestion(draft) : null;

  function updateDraft<K extends keyof ReadinessDraft>(key: K, value: ReadinessDraft[K]) {
    setDraft((current) => (current ? { ...current, [key]: value } : current));
  }

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;

    setProcessing(true);
    setLocalError("");
    setSavedMessage("");
    try {
      const nextDraft = await onUpload(file);
      setDraft(nextDraft);
    } catch (nextError) {
      setLocalError(nextError instanceof Error ? nextError.message : "อัปโหลดหรืออ่านภาพไม่สำเร็จ");
    } finally {
      setProcessing(false);
    }
  }

  async function handleManualDraft() {
    setProcessing(true);
    setLocalError("");
    setSavedMessage("");
    try {
      setDraft(await onCreateManualDraft());
    } catch (nextError) {
      setLocalError(nextError instanceof Error ? nextError.message : "เปิดแบบกรอกเองไม่สำเร็จ");
    } finally {
      setProcessing(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft) return;
    setSaving(true);
    setLocalError("");
    setSavedMessage("");
    try {
      await onConfirm(draft);
      setDraft(null);
      setSavedMessage("ยืนยัน Morning Readiness แล้ว คำแนะนำเช้านี้จะแสดงในหน้า วันนี้ และตาราง โดยไม่เขียนทับตารางฐานถาวร");
    } catch (nextError) {
      setLocalError(nextError instanceof Error ? nextError.message : "บันทึก Morning Readiness ไม่สำเร็จ");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="paper-grid px-5 py-6 sm:px-8 lg:px-10 lg:py-8">
      <section className="grid border border-ink bg-sheet xl:grid-cols-[minmax(0,1.25fr)_minmax(20rem,0.75fr)]">
        <div className="p-6 sm:p-8 lg:p-10">
          <div className="flex items-center gap-2 font-display text-xs font-semibold uppercase text-coral">
            <Sunrise aria-hidden="true" className="size-4" />
            Morning input
          </div>
          <h2 className="mt-5 max-w-3xl font-display text-4xl font-semibold text-balance sm:text-5xl">
            เช็กความพร้อมก่อนให้ตารางตัดสินใจ
          </h2>
          <p className="mt-5 max-w-2xl text-base leading-7 text-pretty text-ink/65">
            อัปโหลดหน้าจอ Training Readiness จาก Garmin ให้ระบบอ่านค่า แล้วตรวจทานร่วมกับพลังงาน อาการล้าขา และความเครียดจริงของคุณ
          </p>

          {!draft && (
            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <input
                ref={fileInputRef}
                id={fileInputId}
                type="file"
                aria-label="อัปโหลดภาพจาก Garmin"
                accept="image/png,image/jpeg,image/webp"
                className="peer sr-only"
                onChange={(event) => void handleFileChange(event)}
                disabled={processing || loading}
              />
              <label
                htmlFor={fileInputId}
                aria-disabled={processing || loading}
                className={cn(
                  "flex min-h-12 cursor-pointer items-center justify-center gap-2 bg-ink px-5 font-display text-sm font-semibold text-sheet outline-none hover:bg-moss peer-focus-visible:ring-2 peer-focus-visible:ring-coral",
                  (processing || loading) && "pointer-events-none cursor-not-allowed opacity-60",
                )}
              >
                {processing ? <Hourglass aria-hidden="true" className="size-5" /> : <ImageUp aria-hidden="true" className="size-5" />}
                {processing ? "กำลังอัปโหลดและอ่านภาพ…" : "อัปโหลดภาพจาก Garmin"}
              </label>
              <button
                type="button"
                onClick={() => void handleManualDraft()}
                disabled={processing || loading}
                className="min-h-12 border border-ink bg-sheet px-5 font-display text-sm font-semibold text-ink outline-none hover:bg-fog focus-visible:ring-2 focus-visible:ring-coral disabled:cursor-not-allowed disabled:opacity-60"
              >
                กรอกข้อมูลเอง
              </button>
            </div>
          )}

          <div className="mt-5 flex items-start gap-3 border-l-4 border-ink/25 bg-fog/60 px-4 py-3 text-sm text-ink/65">
            {cloudEnabled ? <ShieldCheck aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-moss" /> : <CloudOff aria-hidden="true" className="mt-0.5 size-5 shrink-0" />}
            <p className="text-pretty">
              {cloudEnabled
                ? "ภาพต้นฉบับเก็บใน private storage และส่งผ่าน AI Gateway เพื่อถอดค่า โดยค่าจะยังไม่ถูกใช้จนกว่าคุณกดยืนยัน"
                : "ขณะนี้เป็น Preview mode: ทดลองรีวิวได้ แต่ภาพและข้อมูลจะไม่ถูกเก็บถาวร"}
            </p>
          </div>

          {visibleError && (
            <div role="alert" className="mt-4 border-l-4 border-coral bg-coral/10 px-4 py-3 text-sm text-pretty text-ink">
              {visibleError}
            </div>
          )}
          {savedMessage && (
            <div role="status" className="mt-4 flex items-start gap-2 border-l-4 border-moss bg-moss/10 px-4 py-3 text-sm text-pretty text-ink">
              <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-moss" />
              {savedMessage}
            </div>
          )}
        </div>

        <LatestReadinessCard latest={latest} loading={loading} />
      </section>

      {draft && suggestion && (
        <form onSubmit={(event) => void handleSubmit(event)} className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="border border-ink bg-sheet">
            <div className="flex flex-col gap-4 border-b border-ink/15 p-5 sm:flex-row sm:items-start sm:justify-between sm:p-7">
              <div>
                <p className="font-display text-xs font-semibold uppercase text-coral">Review before save</p>
                <h2 className="mt-1 font-display text-2xl font-semibold text-balance">ตรวจค่าที่อ่านจากภาพ</h2>
                <p className="mt-2 text-sm text-pretty text-ink/65">
                  <span className="break-all">{draft.imageName ? `${draft.imageName} · ${confidenceText(draft.confidence)}` : "กรอกเอง · ไม่มีการอ่านค่าด้วย AI"}</span>
                </p>
              </div>
              <DiscardDraftButton onDiscard={() => { setDraft(null); setLocalError(""); }} />
            </div>

            {draft.parseError && (
              <div role="alert" className="mx-5 mt-5 break-words border-l-4 border-coral bg-coral/10 px-4 py-3 text-sm text-pretty text-ink sm:mx-7">
                AI อ่านภาพไม่ครบ: {draft.parseError} — ตรวจและเติมค่าด้วยตัวเองก่อนบันทึกได้
              </div>
            )}

            <div className="grid gap-8 p-5 sm:p-7">
              <fieldset>
                <legend className="font-display text-lg font-semibold text-balance">ค่าจาก Garmin</legend>
                <p className="mt-1 text-sm text-pretty text-ink/65">ช่องที่ไม่ปรากฏในภาพปล่อยว่างได้ ระบบจะไม่เดาค่าแทน</p>
                <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  <Field label="วันที่ของข้อมูล">
                    <input
                      type="date"
                      required
                      min="2000-01-01"
                      max="2100-12-31"
                      value={draft.readinessDate}
                      onChange={(event) => updateDraft("readinessDate", event.target.value)}
                      className={inputClass}
                    />
                  </Field>
                  <Field label="Training Readiness" hint="1–100">
                    <input
                      type="number"
                      min="1"
                      max="100"
                      inputMode="numeric"
                      value={draft.readinessScore ?? ""}
                      onChange={(event) => {
                        const score = optionalNumber(event.target.value);
                        setDraft((current) => current ? { ...current, readinessScore: score, readinessLabel: labelFromScore(score) } : current);
                      }}
                      className={inputClass}
                      placeholder="เช่น 72"
                    />
                  </Field>
                  <Field label="ระดับความพร้อม">
                    <select
                      value={draft.readinessLabel}
                      onChange={(event) => updateDraft("readinessLabel", event.target.value as ReadinessLabel)}
                      className={inputClass}
                    >
                      {Object.entries(labelText).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                  </Field>
                  <Field label="Sleep score" hint="0–100">
                    <input
                      type="number"
                      min="0"
                      max="100"
                      inputMode="numeric"
                      value={draft.sleepScore ?? ""}
                      onChange={(event) => updateDraft("sleepScore", optionalNumber(event.target.value))}
                      className={inputClass}
                      placeholder="ถ้ามีในภาพ"
                    />
                  </Field>
                  <Field label="Recovery time" hint="ชั่วโมง">
                    <input
                      type="number"
                      min="0"
                      max="240"
                      step="0.5"
                      inputMode="decimal"
                      value={draft.recoveryHours ?? ""}
                      onChange={(event) => updateDraft("recoveryHours", optionalNumber(event.target.value))}
                      className={inputClass}
                      placeholder="เช่น 18"
                    />
                  </Field>
                  <Field label="HRV status">
                    <input
                      type="text"
                      value={draft.hrvStatus}
                      onChange={(event) => updateDraft("hrvStatus", event.target.value)}
                      className={inputClass}
                      placeholder="เช่น Balanced"
                    />
                  </Field>
                  <Field label="Acute load">
                    <input
                      type="text"
                      value={draft.acuteLoadStatus}
                      onChange={(event) => updateDraft("acuteLoadStatus", event.target.value)}
                      className={inputClass}
                      placeholder="เช่น Optimal"
                    />
                  </Field>
                  <Field label="Sleep history">
                    <input
                      type="text"
                      value={draft.sleepHistoryStatus}
                      onChange={(event) => updateDraft("sleepHistoryStatus", event.target.value)}
                      className={inputClass}
                      placeholder="ถ้ามีในภาพ"
                    />
                  </Field>
                  <Field label="Stress history">
                    <input
                      type="text"
                      value={draft.stressHistoryStatus}
                      onChange={(event) => updateDraft("stressHistoryStatus", event.target.value)}
                      className={inputClass}
                      placeholder="ถ้ามีในภาพ"
                    />
                  </Field>
                </div>
              </fieldset>

              <fieldset className="border-t border-ink/15 pt-7">
                <legend className="font-display text-lg font-semibold text-balance">เช็กกับความรู้สึกจริง</legend>
                <p className="mt-1 text-sm text-pretty text-ink/65">ส่วนนี้ช่วยกันกรณีนาฬิกาบอกว่าพร้อม แต่ร่างกายหรือชีวิตจริงยังไม่พร้อม</p>
                <div className="mt-5 grid gap-4 sm:grid-cols-3">
                  <Field label="พลังงาน" hint="1 ต่ำ · 5 ดีมาก">
                    <select value={draft.energy} onChange={(event) => updateDraft("energy", Number(event.target.value))} className={inputClass}>
                      {[1, 2, 3, 4, 5].map((value) => <option key={value} value={value}>{value}/5</option>)}
                    </select>
                  </Field>
                  <Field label="ความล้าขา" hint="0 ไม่มี · 5 มาก">
                    <select value={draft.legSoreness} onChange={(event) => updateDraft("legSoreness", Number(event.target.value))} className={inputClass}>
                      {[0, 1, 2, 3, 4, 5].map((value) => <option key={value} value={value}>{value}/5</option>)}
                    </select>
                  </Field>
                  <Field label="ความเครียดงาน" hint="1 ต่ำ · 5 สูง">
                    <select value={draft.workStress} onChange={(event) => updateDraft("workStress", Number(event.target.value))} className={inputClass}>
                      {[1, 2, 3, 4, 5].map((value) => <option key={value} value={value}>{value}/5</option>)}
                    </select>
                  </Field>
                </div>

                <div className="mt-5 grid gap-3 sm:grid-cols-2">
                  <CheckField
                    checked={draft.pain}
                    onChange={(checked) => updateDraft("pain", checked)}
                    title="มีอาการเจ็บ"
                    description="เจ็บเฉพาะจุดหรือเปลี่ยนท่าวิ่ง"
                  />
                  <CheckField
                    checked={draft.illness}
                    onChange={(checked) => updateDraft("illness", checked)}
                    title="มีอาการป่วย"
                    description="ไข้ เจ็บคอ เพลีย หรืออาการระบบหายใจ"
                  />
                </div>

                <Field label="บันทึกเพิ่มเติม" className="mt-5">
                  <textarea
                    rows={4}
                    value={draft.notes}
                    onChange={(event) => updateDraft("notes", event.target.value)}
                    className={cn(inputClass, "resize-y py-3")}
                    placeholder="เช่น นอนดึกจากงาน ขาตึงหลัง HYROX แต่ไม่มีอาการเจ็บ"
                  />
                </Field>
              </fieldset>
            </div>
          </div>

          <aside className="self-start xl:sticky xl:top-6">
            <SuggestionCard suggestion={suggestion} />
            {visibleError && (
              <div role="alert" className="mt-4 border-l-4 border-coral bg-coral/10 px-4 py-3 text-sm text-pretty text-ink">
                {visibleError}
              </div>
            )}
            <button
              type="submit"
              disabled={saving}
              className="mt-4 flex min-h-12 w-full items-center justify-center gap-2 bg-ink px-5 font-display text-sm font-semibold text-sheet outline-none hover:bg-moss focus-visible:ring-2 focus-visible:ring-coral disabled:cursor-not-allowed disabled:opacity-60"
            >
              {saving ? <Hourglass aria-hidden="true" className="size-5" /> : <ClipboardCheck aria-hidden="true" className="size-5" />}
              {saving ? "กำลังยืนยัน…" : "ยืนยันเพื่อใช้ประกอบแผน"}
            </button>
            <p className="mt-3 text-xs leading-5 text-pretty text-ink/60">
              คำแนะนำนี้เป็นกฎช่วยบริหารการซ้อม ไม่ใช่การวินิจฉัยทางการแพทย์ หากเจ็บหน้าอก หน้ามืด ใจสั่นผิดปกติ หรือหายใจลำบาก ให้หยุดและรับการประเมิน
            </p>
          </aside>
        </form>
      )}

      <ReadinessHistory
        history={history}
        loading={loading}
        busy={processing || loading}
        hasDraft={Boolean(draft)}
        onRequestUpload={() => fileInputRef.current?.click()}
      />
    </div>
  );
}

function LatestReadinessCard({ latest, loading }: { latest: DailyReadiness | null; loading: boolean }) {
  if (loading && !latest) {
    return (
      <div className="grid content-center gap-4 border-t border-ink bg-ink p-6 text-sheet sm:p-8 xl:border-l xl:border-t-0" aria-label="กำลังโหลดความพร้อมล่าสุด">
        <div className="h-3 w-28 bg-sheet/20" />
        <div className="size-24 bg-sheet/15" />
        <div className="h-4 w-48 bg-sheet/15" />
      </div>
    );
  }

  if (!latest) {
    return (
      <div className="grid content-center border-t border-ink bg-ink p-6 text-sheet sm:p-8 xl:border-l xl:border-t-0">
        <FileImage aria-hidden="true" className="size-8 text-coral" />
        <h3 className="mt-5 font-display text-2xl font-semibold text-balance">ยังไม่มี baseline ตอนเช้า</h3>
        <p className="mt-3 text-sm leading-6 text-pretty text-sheet/70">เริ่มจากภาพเดียวหรือกรอกเอง แล้วใช้ความเปลี่ยนแปลงหลายวันแทนการตัดสินจากคะแนนครั้งเดียว</p>
      </div>
    );
  }

  const suggestion = getReadinessSuggestion(latest);
  return (
    <div className="border-t border-ink bg-ink p-6 text-sheet sm:p-8 xl:border-l xl:border-t-0">
      <div className="flex items-center justify-between gap-3">
        <p className="font-display text-xs font-semibold uppercase text-coral">Latest confirmed</p>
        <span className="text-xs tabular-nums text-sheet/65">{formatDate(latest.readinessDate)}</span>
      </div>
      <div className="mt-7 flex items-end gap-3">
        <p className="font-display text-7xl font-semibold tabular-nums">{latest.readinessScore ?? "—"}</p>
        <p className="pb-2 text-sm text-sheet/65">/100</p>
      </div>
      <p className="mt-2 font-display text-lg font-semibold text-balance">{suggestion.title}</p>
      <div className="mt-6 grid grid-cols-3 gap-px bg-sheet/15">
        <MiniMetric label="พลังงาน" value={`${latest.energy}/5`} />
        <MiniMetric label="ล้าขา" value={`${latest.legSoreness}/5`} />
        <MiniMetric label="งานเครียด" value={`${latest.workStress}/5`} />
      </div>
    </div>
  );
}

function SuggestionCard({ suggestion }: { suggestion: ReadinessSuggestion }) {
  const Icon = suggestion.level === "hold"
    ? AlertTriangle
    : suggestion.level === "go"
      ? ShieldCheck
      : suggestion.level === "adjust"
        ? Activity
        : HeartPulse;

  return (
    <section className={cn("border p-6", suggestionTone(suggestion.level))} aria-live="polite">
      <div className="flex items-center gap-2 font-display text-xs font-semibold uppercase">
        <Icon aria-hidden="true" className="size-4" />
        {suggestion.label}
      </div>
      <h2 className="mt-5 font-display text-2xl font-semibold text-balance">{suggestion.title}</h2>
      <p className="mt-3 text-sm leading-6 text-pretty opacity-75">{suggestion.body}</p>
      <div className="mt-5 border-t border-current/20 pt-5">
        <p className="font-display text-xs font-semibold uppercase opacity-60">ทำอย่างไร</p>
        <p className="mt-2 text-sm font-semibold leading-6 text-pretty">{suggestion.action}</p>
      </div>
      <ul className="mt-5 grid gap-2 text-xs opacity-70" aria-label="เหตุผลประกอบคำแนะนำ">
        {suggestion.reasons.map((reason) => (
          <li key={reason} className="flex items-start gap-2">
            <Check aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
            {reason}
          </li>
        ))}
      </ul>
    </section>
  );
}

function ReadinessHistory({
  history,
  loading,
  busy,
  hasDraft,
  onRequestUpload,
}: {
  history: DailyReadiness[];
  loading: boolean;
  busy: boolean;
  hasDraft: boolean;
  onRequestUpload: () => void;
}) {
  return (
    <section className="mt-6 border border-ink bg-sheet">
      <div className="flex items-end justify-between gap-4 border-b border-ink/15 p-5 sm:p-7">
        <div>
          <p className="font-display text-xs font-semibold uppercase text-coral">Trend, not verdict</p>
          <h2 className="mt-1 font-display text-2xl font-semibold text-balance">Readiness ที่ยืนยันล่าสุด</h2>
        </div>
        {history.length > 0 && <p className="hidden text-xs text-ink/60 sm:block">แสดงสูงสุด 7 วัน</p>}
      </div>

      {loading && history.length === 0 ? (
        <div className="grid gap-px bg-ink/10 sm:grid-cols-2 xl:grid-cols-4" aria-label="กำลังโหลดประวัติ readiness">
          {[0, 1, 2, 3].map((item) => (
            <div key={item} className="grid gap-4 bg-sheet p-5">
              <div className="h-3 w-24 bg-fog" />
              <div className="h-10 w-16 bg-fog" />
              <div className="h-3 w-32 bg-fog" />
            </div>
          ))}
        </div>
      ) : history.length === 0 ? (
        <div className="grid justify-items-start p-6 sm:p-8">
          <CalendarDays aria-hidden="true" className="size-7 text-ink/55" />
          <h3 className="mt-4 font-display text-lg font-semibold text-balance">ยังไม่มีแนวโน้มให้เปรียบเทียบ</h3>
          <p className="mt-2 max-w-xl text-sm leading-6 text-pretty text-ink/65">บันทึกตอนเช้าอย่างสม่ำเสมอ 3–7 วัน แล้วค่อยดู pattern ร่วมกับ session ที่ทำจริง</p>
          {!hasDraft && (
            <button
              type="button"
              onClick={onRequestUpload}
              disabled={busy}
              className="mt-5 min-h-11 cursor-pointer border border-ink px-4 py-2.5 font-display text-sm font-semibold outline-none hover:bg-fog focus-visible:ring-2 focus-visible:ring-coral disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busy ? "กำลังอ่านภาพ…" : "เพิ่มข้อมูลวันแรก"}
            </button>
          )}
        </div>
      ) : (
        <ol className="grid gap-px bg-ink/15 sm:grid-cols-2 xl:grid-cols-4">
          {history.slice(0, 7).map((entry) => {
            const suggestion = getReadinessSuggestion(entry);
            return (
              <li key={entry.id} className="bg-sheet p-5">
                <div className="flex items-start justify-between gap-3">
                  <p className="text-xs tabular-nums text-ink/65">{formatDate(entry.readinessDate)}</p>
                  <span className={cn(
                    "px-2 py-1 font-display text-xs font-semibold uppercase",
                    suggestion.level === "go" ? "bg-moss text-sheet" : suggestion.level === "hold" ? "bg-coral text-ink" : "bg-fog text-ink",
                  )}>
                    {suggestion.label}
                  </span>
                </div>
                <div className="mt-5 flex items-end gap-2">
                  <p className="font-display text-4xl font-semibold tabular-nums">{entry.readinessScore ?? "—"}</p>
                  <p className="pb-1 text-xs text-ink/60">/100</p>
                </div>
                <dl className="mt-5 grid grid-cols-3 gap-2 border-t border-ink/10 pt-4 text-center">
                  <HistoryDatum icon={Sparkles} label="พลัง" value={`${entry.energy}/5`} />
                  <HistoryDatum icon={Activity} label="ขา" value={`${entry.legSoreness}/5`} />
                  <HistoryDatum icon={MoonStar} label="นอน" value={entry.sleepScore === null ? "—" : String(entry.sleepScore)} />
                </dl>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

function Field({
  label,
  hint,
  className,
  children,
}: {
  label: string;
  hint?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <label className={cn("grid content-start gap-2 text-sm font-medium", className)}>
      <span className="flex items-baseline justify-between gap-2">
        <span>{label}</span>
        {hint && <span className="text-xs font-normal text-ink/60">{hint}</span>}
      </span>
      {children}
    </label>
  );
}

function CheckField({
  checked,
  onChange,
  title,
  description,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  title: string;
  description: string;
}) {
  return (
    <label className={cn(
      "flex min-h-20 cursor-pointer items-start gap-3 border p-4 outline-none focus-within:ring-2 focus-within:ring-coral",
      checked ? "border-coral bg-coral/10" : "border-ink/20 bg-sheet hover:bg-fog/50",
    )}>
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} className="mt-1 size-5 shrink-0 accent-[var(--color-coral)]" />
      <span>
        <span className="block text-sm font-semibold">{title}</span>
        <span className="mt-1 block text-xs leading-5 text-pretty text-ink/65">{description}</span>
      </span>
    </label>
  );
}

function MiniMetric({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-ink py-3 text-center">
      <p className="font-display text-lg font-semibold tabular-nums">{value}</p>
      <p className="mt-1 text-xs text-sheet/65">{label}</p>
    </div>
  );
}

function HistoryDatum({ icon: Icon, label, value }: { icon: typeof Activity; label: string; value: string }) {
  return (
    <div>
      <dt className="flex items-center justify-center gap-1 text-xs text-ink/60"><Icon aria-hidden="true" className="size-3" />{label}</dt>
      <dd className="mt-1 font-display text-sm font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

function DiscardDraftButton({ onDiscard }: { onDiscard: () => void }) {
  return (
    <AlertDialog.Root>
      <AlertDialog.Trigger asChild>
        <button type="button" className="flex min-h-11 shrink-0 items-center justify-center gap-2 border border-ink/20 px-3 text-sm font-medium outline-none hover:bg-fog focus-visible:ring-2 focus-visible:ring-coral">
          <X aria-hidden="true" className="size-4" />
          ยกเลิก
        </button>
      </AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-40 bg-ink/70" />
        <AlertDialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[90dvh] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto border border-ink bg-sheet p-6 shadow-xl outline-none">
          <AlertDialog.Title className="font-display text-xl font-semibold text-balance">ยกเลิกข้อมูลที่กำลังตรวจ?</AlertDialog.Title>
          <AlertDialog.Description className="mt-3 text-sm leading-6 text-pretty text-ink/60">ค่าที่แก้ในฟอร์มนี้จะหาย แต่ภาพที่อัปโหลดแล้วอาจยังอยู่ใน private storage เพื่อให้ระบบติดตามสถานะการอ่านภาพ</AlertDialog.Description>
          <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
            <AlertDialog.Cancel className="min-h-11 border border-ink px-4 text-sm font-semibold outline-none hover:bg-fog focus-visible:ring-2 focus-visible:ring-coral">กลับไปตรวจต่อ</AlertDialog.Cancel>
            <AlertDialog.Action onClick={onDiscard} className="min-h-11 bg-coral px-4 text-sm font-semibold text-ink outline-none hover:bg-coral/90 focus-visible:ring-2 focus-visible:ring-ink">ยกเลิกข้อมูลนี้</AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
