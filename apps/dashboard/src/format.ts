/** Formatting that stays out of components: dates, durations, grades, numbers. */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function relativeTime(iso: string, now = Date.now()): string {
  const diff = now - new Date(iso).getTime();
  if (!Number.isFinite(diff)) return "unknown";
  if (diff < MINUTE) return "just now";
  if (diff < HOUR) return `${Math.round(diff / MINUTE)}m ago`;
  if (diff < DAY) return `${Math.round(diff / HOUR)}h ago`;
  if (diff < 30 * DAY) return `${Math.round(diff / DAY)}d ago`;
  return `${Math.round(diff / (30 * DAY))}mo ago`;
}

export function ageInDays(iso: string, now = Date.now()): number {
  return Math.max(0, Math.floor((now - new Date(iso).getTime()) / DAY));
}

/** 48 → "48s", 214 → "3m 34s", 4_020 → "1h 7m". Unknown stays a dash, not "0s". */
export function duration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return "—";
  // Rounded first: 59.6 seconds is a minute, and "60s" is a number no clock ever shows.
  const whole = Math.round(seconds);
  if (whole < 60) return `${whole}s`;
  const minutes = Math.floor(whole / 60);
  if (minutes < 60) return `${minutes}m ${whole % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

export function dayLabel(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function monthDay(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function fullDate(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** 95 → "A", 82 → "B", 61 → "C". The grade is for humans who do not think in 0-100. */
export function gradeOf(score: number): string {
  if (score >= 95) return "A";
  if (score >= 90) return "A−";
  if (score >= 85) return "B+";
  if (score >= 80) return "B";
  if (score >= 75) return "B−";
  if (score >= 70) return "C+";
  if (score >= 60) return "C";
  if (score >= 50) return "D";
  return "E";
}

/** The console colour for a score: a phosphor-green-to-red ramp, borrowed from the flow-intel
   grade map. Independent of gradeOf's letters so the two can tune separately — this one drives
   the ring stroke and glow, gradeOf drives the text a human reads. */
export function gradeColor(score: number): string {
  if (score >= 87) return "#00ff88";
  if (score >= 80) return "#00ee77";
  if (score >= 67) return "#66ff99";
  if (score >= 60) return "#a3e8ab";
  if (score >= 47) return "#f7d774";
  if (score >= 40) return "#f7b96e";
  if (score >= 33) return "#ff8c5a";
  if (score >= 27) return "#ff7042";
  if (score >= 20) return "#ff5d5d";
  return "#ff3b3b";
}

export function toneOf(score: number): "good" | "warn" | "bad" {
  if (score >= 90) return "good";
  if (score >= 75) return "warn";
  return "bad";
}

export function signed(value: number): string {
  if (value > 0) return `+${value}`;
  return `${value}`;
}

export function plural(count: number, singular: string, pluralForm?: string): string {
  return count === 1 ? singular : (pluralForm ?? `${singular}s`);
}

export function percent(value: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((value / total) * 100);
}

export function clamp(value: number, min = 0, max = 100): number {
  return Math.min(max, Math.max(min, value));
}
