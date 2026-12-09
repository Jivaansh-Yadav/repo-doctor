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

/** The colour of a score. One ramp, green to red, through the same five severities the tables use,
   so a 92 in a ring and a 92 in a row are the same green. `gradeOf` letters tune separately — this
   drives fills and strokes, that drives the text a human reads. */
export function gradeColor(score: number): string {
  if (score >= 87) return "#2ec27e";
  if (score >= 80) return "#3ecb8a";
  if (score >= 67) return "#5ccf95";
  if (score >= 60) return "#86d3a2";
  if (score >= 47) return "#f5c451";
  if (score >= 40) return "#f5b544";
  if (score >= 33) return "#f5a353";
  if (score >= 27) return "#ef8b4c";
  if (score >= 20) return "#f2555a";
  return "#e2484d";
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
