/**
 * The toast stack: bottom right, three at most, counted down per tone.
 *
 * It renders once, in `App`, and listens to `notify()` rather than being driven by props — a scan
 * started from a table row and a scan started from the report toolbar both end here without either
 * view having to lift state into the router.
 *
 * Accessibility is not decorative here: the container is a polite live region, so a screen reader
 * hears the outcome without stealing focus from whatever the person is reading, and every card has a
 * real dismiss button rather than only a timer.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { subscribeNotifications, type Notice } from "../notify.js";

const MAX_VISIBLE = 3;

const MARK: Record<Notice["tone"], string> = {
  success: "✓",
  warn: "!",
  error: "✕",
  info: "i",
};

export function Toaster() {
  const [items, setItems] = useState<Notice[]>([]);
  const timers = useRef(new Map<number, number>());

  const dismiss = useCallback((id: number) => {
    setItems((list) => list.filter((notice) => notice.id !== id));
    const timer = timers.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timers.current.delete(id);
    }
  }, []);

  useEffect(
    () =>
      subscribeNotifications((notice) => {
        setItems((list) => [...list, notice].slice(-MAX_VISIBLE));
        timers.current.set(
          notice.id,
          window.setTimeout(() => dismiss(notice.id), notice.ttlMs),
        );
      }),
    [dismiss],
  );

  useEffect(() => {
    const live = timers.current;
    return () => {
      for (const timer of live.values()) window.clearTimeout(timer);
      live.clear();
    };
  }, []);

  return (
    <div className="toaster" role="region" aria-live="polite" aria-label="Notifications">
      {items.map((notice) => (
        <article key={notice.id} className="toast" data-tone={notice.tone}>
          <span className="toast-mark" aria-hidden="true">
            {MARK[notice.tone]}
          </span>
          <div className="toast-body">
            <p className="toast-title">{notice.title}</p>
            {notice.body === undefined ? null : <p className="toast-text">{notice.body}</p>}
          </div>
          <button
            type="button"
            className="toast-close"
            onClick={() => dismiss(notice.id)}
            aria-label={`Dismiss: ${notice.title}`}
          >
            ✕
          </button>
        </article>
      ))}
    </div>
  );
}
