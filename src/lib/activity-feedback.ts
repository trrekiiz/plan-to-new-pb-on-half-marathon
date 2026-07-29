import type { ActivitySummary } from "../types/activity";
import type { WorkoutKind } from "../types/training";

export type ActivityFeedbackLevel = "on_target" | "caution" | "high_load" | "needs_data";

export type ActivityFeedback = {
  level: ActivityFeedbackLevel;
  label: string;
  title: string;
  body: string;
  action: string;
  confidence: number;
};

function formatPace(secondsPerKm: number | null) {
  if (!secondsPerKm || !Number.isFinite(secondsPerKm)) return null;
  const rounded = Math.round(secondsPerKm);
  return `${Math.floor(rounded / 60)}:${String(rounded % 60).padStart(2, "0")}/กม.`;
}

function roundedPercent(value: number | null) {
  return value === null || !Number.isFinite(value) ? null : Math.round(value);
}

function summarySentence(summary: ActivitySummary) {
  const distance = summary.distanceMeters > 0 ? `${(summary.distanceMeters / 1000).toFixed(2)} กม.` : null;
  const pace = formatPace(summary.averagePaceSecondsPerKm);
  const averageHr = summary.heartRate.average ? `HR เฉลี่ย ${Math.round(summary.heartRate.average)}` : null;
  const averagePower = summary.power.average ? `Power ${Math.round(summary.power.average)} W` : null;
  return [distance, pace, averageHr, averagePower].filter(Boolean).join(" · ");
}

/**
 * Deterministic post-session interpretation. It intentionally avoids changing
 * thresholds from one activity and leaves pain/RPE decisions to the human
 * check-in.
 */
export function getActivityFeedback(
  summary: ActivitySummary,
  plannedKind?: WorkoutKind | null,
): ActivityFeedback {
  const easyPercent = roundedPercent(summary.analysis.easyHeartRatePercent);
  const aboveEasyPercent = roundedPercent(summary.analysis.aboveEasyHeartRatePercent);
  const drift = summary.analysis.heartRateDrift?.percent ?? null;
  const sessionSummary = summarySentence(summary);
  const hasUsefulHeartRate = summary.analysis.recordedHeartRateSeconds >= Math.min(600, summary.durationSeconds * 0.5);

  if (!hasUsefulHeartRate) {
    return {
      level: "needs_data",
      label: "ต้องเติมความรู้สึก",
      title: "อ่านกิจกรรมได้ แต่ HR ไม่พอสำหรับตัดสิน effort",
      body: `${sessionSummary || "ไฟล์กิจกรรมถูกอ่านแล้ว"} ระบบจะไม่เดาความหนักจาก pace เพียงอย่างเดียว`,
      action: "กรอก RPE อาการล้า และ pain ใน post-run check-in",
      confidence: 58,
    };
  }

  if (plannedKind === "easy" || plannedKind === "long") {
    if ((aboveEasyPercent ?? 0) >= 25 || (drift !== null && drift >= 8)) {
      const reason = (aboveEasyPercent ?? 0) >= 25
        ? `ใช้เวลาเหนือ Easy HR ${aboveEasyPercent}%`
        : `HR drift ${drift?.toFixed(1)}%`;
      return {
        level: "caution",
        label: "Easy หลุดความหนัก",
        title: "จบงานได้ แต่ stimulus หนักกว่า Easy ที่วางไว้",
        body: `${sessionSummary} · ${reason}`,
        action: "ครั้งถัดไปคง Easy ที่ขอบล่าง และใช้ RPE/อาการล้าตัดสินก่อนเพิ่มระยะ",
        confidence: drift === null ? 84 : 90,
      };
    }

    if ((easyPercent ?? 0) >= 65 && (aboveEasyPercent ?? 100) <= 15) {
      return {
        level: "on_target",
        label: "ตรงเป้า",
        title: plannedKind === "long" ? "Long Run คุม aerobic ได้ดี" : "Easy Run คุม effort ได้จริง",
        body: `${sessionSummary} · อยู่ใน Easy HR ${easyPercent}%`,
        action: "เก็บ RPE และอาการล้าหลังวิ่งเพื่อยืนยันว่าฟื้นตัวตามคาด",
        confidence: 92,
      };
    }

    return {
      level: "on_target",
      label: "Aerobic check",
      title: "หัวใจไม่พุ่ง แต่ข้อมูลยังไม่ชี้ว่าต้องเพิ่มโหลด",
      body: `${sessionSummary} · อยู่ใน Easy HR ${easyPercent ?? 0}%`,
      action: "ทำ session ถัดไปตามแผนเดิมและเก็บ baseline ต่อ",
      confidence: 78,
    };
  }

  const edwardsLoad = summary.analysis.edwards.load;
  if (plannedKind === "hyrox" || plannedKind === "quality" || plannedKind === "race") {
    return {
      level: edwardsLoad >= 220 ? "high_load" : "on_target",
      label: edwardsLoad >= 220 ? "High load" : "Quality stimulus",
      title: edwardsLoad >= 220 ? "งานหนักก้อนใหญ่—ครั้งถัดไปต้องเป็น recovery gate" : "ได้งานคุณภาพตามประเภท session",
      body: `${sessionSummary} · HR load ${Math.round(edwardsLoad)}`,
      action: "อย่าใช้ Max HR อย่างเดียวตัดสิน ให้เช็ก RPE, pain, การนอน และล้าขาก่อน session ถัดไป",
      confidence: 88,
    };
  }

  if ((aboveEasyPercent ?? 0) >= 35 || edwardsLoad >= 220) {
    return {
      level: "high_load",
      label: "Unplanned hard load",
      title: "กิจกรรมนี้ต้องนับเป็นงานหนักในสัปดาห์",
      body: `${sessionSummary} · เหนือ Easy HR ${aboveEasyPercent ?? 0}% · HR load ${Math.round(edwardsLoad)}`,
      action: "จับคู่ประเภทกิจกรรมให้ถูกก่อนให้ระบบวาง session หนักครั้งถัดไป",
      confidence: 84,
    };
  }

  return {
    level: "on_target",
    label: "Activity captured",
    title: "ข้อมูลจริงพร้อมใช้ประกอบแผนแล้ว",
    body: sessionSummary || "ระบบอ่านไฟล์กิจกรรมสำเร็จ",
    action: "จับคู่กับ session หรือเก็บเป็นกิจกรรมนอกแผน แล้วกรอก RPE/pain เพิ่ม",
    confidence: 76,
  };
}
