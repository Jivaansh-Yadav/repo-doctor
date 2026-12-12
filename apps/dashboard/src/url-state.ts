import { useCallback, useEffect, useState } from "react";
import { parseQuery, replaceQuery, type Query } from "./route.js";

/**
 * One piece of page state that lives in the query string.
 *
 * The panels that use this — the reading, the ledger's filter and search, an open fix — own their
 * own key. They read it once from the address bar, so a link carries what the sender was looking at,
 * and write it back on every change with `replaceState`: typing in a search box is not a sequence of
 * pages you would want to press Back through.
 *
 * Two things stay out of React on purpose. A write does not travel up to the app's route state —
 * that would re-render the whole report, charts included, on every keystroke — and the value is
 * re-read on `popstate`, which is the only way the address bar moves without telling the app first.
 *
 * `fallback` is what the page shows when the URL says nothing, and it is never `null`: a key whose
 * absence means something (the `Add a repository` dialog) is read by the app itself rather than
 * through here.
 */
export function useQueryValue<K extends keyof Query>(
  key: K,
  fallback: NonNullable<Query[K]>,
): readonly [NonNullable<Query[K]>, (next: NonNullable<Query[K]>) => void] {
  const read = useCallback((): NonNullable<Query[K]> => {
    const named = parseQuery(window.location.search)[key];
    // An unrecognised value in the URL (`?sev=urgent`) is dropped by `parseQuery`, so the fallback
    // is what a hand-edited link gets.
    return (named ?? fallback) as NonNullable<Query[K]>;
  }, [key, fallback]);

  const [value, setValue] = useState<NonNullable<Query[K]>>(read);

  useEffect(() => {
    const sync = () => setValue(read());
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, [read]);

  const write = useCallback(
    (next: NonNullable<Query[K]>) => {
      setValue(next);
      // A value that matches the page's default is written as absence, so the URL stays as short as
      // the page a reader actually sees: no `?sev=all`, no `?q=`.
      replaceQuery({ [key]: next === fallback ? null : next } as unknown as Partial<Query>);
    },
    [key, fallback],
  );

  return [value, write] as const;
}
