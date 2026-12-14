import { useEffect, useMemo, useRef, useState } from "react";
import type { RepositoryListItem } from "../api.js";
import { assessmentOf } from "../model.js";
import type { Theme } from "../theme.js";

interface PaletteItem {
  id: string;
  group: "Actions" | "Navigation" | "Repositories";
  label: string;
  meta?: string;
  score?: number | null;
  keywords?: string;
  run: () => void;
}

/**
 * Global Command Palette (`⌘K` / `Ctrl+K`) for instant navigation across repositories,
 * pages, theme switching, refresh, and keyboard shortcuts.
 */
export function CommandPalette({
  open,
  onClose,
  repos,
  theme,
  onNavigate,
  onOpenRepo,
  onToggleTheme,
  onAddRepo,
  onRefresh,
  onOpenShortcuts,
}: {
  open: boolean;
  onClose: () => void;
  repos: readonly RepositoryListItem[];
  theme: Theme;
  onNavigate: (page: "portfolio" | "directory" | "connect") => void;
  onOpenRepo: (fullName: string) => void;
  onToggleTheme: () => void;
  onAddRepo: () => void;
  onRefresh: () => void;
  onOpenShortcuts: () => void;
}) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  const items = useMemo<PaletteItem[]>(() => {
    const base: PaletteItem[] = [
      {
        id: "nav-portfolio",
        group: "Navigation",
        label: "Go to Portfolio",
        meta: "/portfolio",
        keywords: "home overview dashboard estate",
        run: () => onNavigate("portfolio"),
      },
      {
        id: "nav-repos",
        group: "Navigation",
        label: "Go to Repositories",
        meta: "/repositories",
        keywords: "directory list all repos",
        run: () => onNavigate("directory"),
      },
      {
        id: "nav-connect",
        group: "Navigation",
        label: "Go to Connect GitHub",
        meta: "/connect",
        keywords: "auth login oauth account sign in",
        run: () => onNavigate("connect"),
      },
      {
        id: "act-theme",
        group: "Actions",
        label: theme === "dark" ? "Switch to Light theme" : "Switch to Dark theme",
        meta: "Appearance",
        keywords: "theme dark light mode color",
        run: onToggleTheme,
      },
      {
        id: "act-refresh",
        group: "Actions",
        label: "Refresh repository data",
        meta: "Reload from Neon",
        keywords: "reload sync fetch latest",
        run: onRefresh,
      },
      {
        id: "act-add",
        group: "Actions",
        label: "Add repository by name",
        meta: "Watch",
        keywords: "watch track new owner/repo",
        run: onAddRepo,
      },
      {
        id: "act-shortcuts",
        group: "Actions",
        label: "Keyboard shortcuts",
        meta: "?",
        keywords: "help hotkeys keys cheat sheet",
        run: onOpenShortcuts,
      },
    ];

    const repoItems: PaletteItem[] = repos.map((repo) => {
      const latest = assessmentOf(repo);
      return {
        id: `repo-${repo.fullName}`,
        group: "Repositories",
        label: repo.fullName,
        meta: repo.isPrivate ? "Private" : "Public",
        score: latest?.score ?? null,
        keywords: `${repo.owner} ${repo.name} ${repo.isPrivate ? "private" : "public"}`,
        run: () => onOpenRepo(repo.fullName),
      };
    });

    const all = [...repoItems, ...base];
    const needle = query.trim().toLowerCase();
    if (needle === "") return [...base, ...repoItems.slice(0, 8)];

    return all
      .filter((item) => {
        const hay = `${item.label} ${item.meta ?? ""} ${item.keywords ?? ""}`.toLowerCase();
        return hay.includes(needle);
      })
      .slice(0, 14);
  }, [repos, theme, query, onNavigate, onOpenRepo, onToggleTheme, onAddRepo, onRefresh, onOpenShortcuts]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, items.length]);

  if (!open) return null;

  function execute(item: PaletteItem) {
    onClose();
    item.run();
  }

  return (
    <div className="modal-backdrop palette-backdrop" role="presentation" onClick={onClose}>
      <div
        className="palette-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="palette-input-row">
          <svg className="palette-search-icon" viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
            <circle cx="9" cy="9" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
            <path d="M13.5 13.5L17 17" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
          <input
            ref={inputRef}
            type="search"
            className="palette-input"
            placeholder="Jump to repository, page, or action…"
            aria-label="Command palette search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                onClose();
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                setActiveIndex((i) => (items.length === 0 ? 0 : (i + 1) % items.length));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActiveIndex((i) => (items.length === 0 ? 0 : (i - 1 + items.length) % items.length));
              } else if (event.key === "Enter" && items[activeIndex]) {
                event.preventDefault();
                execute(items[activeIndex]!);
              }
            }}
          />
          <kbd className="palette-kbd">Esc</kbd>
        </div>

        <div className="palette-results" role="listbox" aria-label="Commands and repositories">
          {items.length === 0 ? (
            <p className="palette-empty muted small">No commands or repositories match "{query.trim()}".</p>
          ) : (
            items.map((item, idx) => {
              const prevGroup = idx > 0 ? items[idx - 1]?.group : null;
              const showGroup = item.group !== prevGroup;
              const tone =
                item.score === undefined || item.score === null
                  ? "neutral"
                  : item.score >= 90
                    ? "good"
                    : item.score >= 75
                      ? "warn"
                      : "bad";
              return (
                <div key={item.id}>
                  {showGroup ? <div className="palette-group">{item.group}</div> : null}
                  <button
                    type="button"
                    role="option"
                    aria-selected={idx === activeIndex}
                    className={`palette-item${idx === activeIndex ? " is-active" : ""}`}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => execute(item)}
                  >
                    <span className="palette-item-label">{item.label}</span>
                    <span className="palette-item-meta">
                      {item.score !== undefined && item.score !== null ? (
                        <span className={`mono tone-text-${tone}`}>{item.score}</span>
                      ) : null}
                      {item.meta ? <span className="muted small">{item.meta}</span> : null}
                    </span>
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="palette-foot muted small">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> navigate · <kbd>↵</kbd> select · <kbd>Esc</kbd> close
          </span>
          <span>
            <kbd>?</kbd> shortcuts
          </span>
        </div>
      </div>
    </div>
  );
}
