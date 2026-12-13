import { useEffect, useMemo, useRef, useState } from "react";
import { searchRepositories, type RepositoryListItem } from "../api.js";
import { assessmentOf } from "../model.js";
import { relativeTime } from "../format.js";

/**
 * Instant repository analytics search for the sidebar rail.
 *
 * Public repositories are intentionally kept out of "Recently scanned" and discovered here instead
 * (alongside any private repositories owned by the signed-in GitHub user). Supports `/` or `⌘K`
 * focus shortcuts and full keyboard arrow navigation.
 */
export function RepoSearch({
  repos,
  demo,
  onOpen,
}: {
  repos: readonly RepositoryListItem[];
  demo: boolean;
  onOpen: (fullName: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [remote, setRemote] = useState<RepositoryListItem[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      const inInput =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable);

      if ((event.key === "k" && (event.metaKey || event.ctrlKey)) || (event.key === "/" && !inInput)) {
        event.preventDefault();
        inputRef.current?.focus();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const onOutside = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onOutside);
    return () => document.removeEventListener("mousedown", onOutside);
  }, []);

  useEffect(() => {
    if (!open || demo) {
      setRemote(null);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setLoading(true);
      void searchRepositories(query, controller.signal)
        .then((results) => {
          setRemote(results);
        })
        .catch(() => {
          // Fall back silently to already-loaded client repository list.
          setRemote(null);
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, query.trim() === "" ? 0 : 120);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, open, demo]);

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const merged = [...repos, ...(remote ?? [])];
    const deduped: RepositoryListItem[] = [];
    const seen = new Set<string>();
    for (const item of merged) {
      const key = item.fullName.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(item);
    }

    const filtered =
      needle === ""
        ? deduped
        : deduped.filter(
            (item) =>
              item.fullName.toLowerCase().includes(needle) ||
              item.name.toLowerCase().includes(needle) ||
              item.owner.toLowerCase().includes(needle),
          );

    return filtered
      .sort((a, b) => {
        if (needle !== "") {
          const aExact = a.name.toLowerCase() === needle || a.fullName.toLowerCase() === needle ? 0 : 1;
          const bExact = b.name.toLowerCase() === needle || b.fullName.toLowerCase() === needle ? 0 : 1;
          if (aExact !== bExact) return aExact - bExact;
          const aPrefix = a.name.toLowerCase().startsWith(needle) ? 0 : 1;
          const bPrefix = b.name.toLowerCase().startsWith(needle) ? 0 : 1;
          if (aPrefix !== bPrefix) return aPrefix - bPrefix;
        }
        const aScore = assessmentOf(a)?.score ?? -1;
        const bScore = assessmentOf(b)?.score ?? -1;
        return bScore - aScore || a.fullName.localeCompare(b.fullName);
      })
      .slice(0, 8);
  }, [repos, remote, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, matches.length]);

  function selectRepo(fullName: string) {
    setOpen(false);
    setQuery("");
    onOpen(fullName);
  }

  return (
    <div className="rail-search" ref={rootRef}>
      <label className="rail-search-box">
        <svg className="rail-search-icon" viewBox="0 0 20 20" width="14" height="14" aria-hidden="true">
          <circle cx="9" cy="9" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <path d="M13.5 13.5L17 17" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
        <input
          ref={inputRef}
          type="search"
          role="combobox"
          aria-expanded={open}
          aria-label="Search repository analytics"
          aria-controls="rail-search-results"
          placeholder="Search repo analytics…"
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              setOpen(false);
              inputRef.current?.blur();
            } else if (event.key === "ArrowDown") {
              event.preventDefault();
              setOpen(true);
              setActiveIndex((i) => (matches.length === 0 ? 0 : (i + 1) % matches.length));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setActiveIndex((i) =>
                matches.length === 0 ? 0 : (i - 1 + matches.length) % matches.length,
              );
            } else if (event.key === "Enter" && matches[activeIndex]) {
              event.preventDefault();
              selectRepo(matches[activeIndex]!.fullName);
            }
          }}
        />
        <kbd className="rail-search-kbd" aria-hidden="true">/</kbd>
      </label>

      {open ? (
        <div className="rail-search-pop" id="rail-search-results" role="listbox" aria-label="Matching repositories">
          <div className="rail-search-head">
            <span>{query.trim() === "" ? "Public & accessible analytics" : `Matches for "${query.trim()}"`}</span>
            <span className="muted">{loading ? "searching…" : `${matches.length} shown`}</span>
          </div>
          {matches.length === 0 ? (
            <p className="rail-search-empty muted small">
              No public repository matches "{query.trim()}". Private repos require signing in as the owner.
            </p>
          ) : (
            <ul className="rail-search-list">
              {matches.map((item, idx) => {
                const latest = assessmentOf(item);
                const tone =
                  latest === null
                    ? "neutral"
                    : latest.score >= 90
                      ? "good"
                      : latest.score >= 75
                        ? "warn"
                        : "bad";
                return (
                  <li key={item.fullName} role="option" aria-selected={idx === activeIndex}>
                    <button
                      type="button"
                      className={`rail-search-row${idx === activeIndex ? " is-highlighted" : ""}`}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => selectRepo(item.fullName)}
                    >
                      <span className={`rail-search-score tone-text-${tone}`}>
                        {latest ? latest.score : "—"}
                      </span>
                      <span className="rail-search-info">
                        <span className="rail-search-name">
                          <span className="rail-owner">{item.owner}/</span>
                          {item.name}
                        </span>
                        <span className="rail-search-meta">
                          {item.isPrivate ? "Private" : "Public"}
                          {latest ? ` · ${latest.findings === 0 ? "clean" : `${latest.findings} open`} · ${relativeTime(latest.createdAt)}` : " · unscanned"}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
