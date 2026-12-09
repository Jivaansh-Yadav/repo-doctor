/**
 * One channel for "something happened while you were looking somewhere else".
 *
 * A scan is the app's only long-running job, and it finishes ten to ninety seconds after the click
 * that started it — usually while the person has moved on to read the report they already had. A
 * toast is the cheapest way to answer a question the page can no longer answer in place, and it is
 * the reason this is a module of its own rather than a piece of App state: the scan button lives in
 * two views, the toast renders once, and neither needs to know about the other.
 *
 * Deliberately tiny: a publish, a subscribe, a sequence number for keys. Anything more (a queue, a
 * priority, a dedupe window) is a state machine pretending to be a notification.
 */

export type NoticeTone = "success" | "warn" | "error" | "info";

export interface Notice {
  /** Stable per notice so React can key a list without re-mounting the one that is animating. */
  id: number;
  tone: NoticeTone;
  title: string;
  body?: string;
  /** How long the card stays up. A failure earns more reading time than a confirmation. */
  ttlMs: number;
}

type Listener = (notice: Notice) => void;

const listeners = new Set<Listener>();
let sequence = 0;

const DEFAULT_TTL: Record<NoticeTone, number> = {
  success: 5200,
  info: 5200,
  warn: 7000,
  error: 9000,
};

export function notify(input: {
  tone?: NoticeTone;
  title: string;
  body?: string;
  ttlMs?: number;
}): Notice {
  const tone = input.tone ?? "info";
  const notice: Notice = {
    id: (sequence += 1),
    tone,
    title: input.title,
    body: input.body,
    ttlMs: input.ttlMs ?? DEFAULT_TTL[tone],
  };
  for (const listener of listeners) listener(notice);
  return notice;
}

export function subscribeNotifications(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
