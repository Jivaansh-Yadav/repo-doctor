/**
 * The shell: the rail, the route, and the one fetch that fills both.
 *
 * There is no router dependency. A route is a path - `/portfolio`, `/r/owner/name`,
 * `/repositories`, `/connect`, `/cli` - read by `matchRoute` and written by `routePath`, both in
 * `route.ts`. The Worker serves the dashboard for any path behind its API (`not_found_handling` is
 * `single-page-application`), so these are real URLs: pasteable, readable in a log, and a fragment
 * after the path is a section of the report rather than a second route.
 *
 * Navigation is one delegated click listener plus `popstate`, which is what keeps a plain `<a href>`
 * working - middle-click, cmd-click and "open in new tab" all go to the browser, and the browser
 * arrives at the same page because the URL is real.
 *
 * Three things are deliberately outside React's normal data flow:
 *
 * - `cache` (a ref) holds a report already fetched during this visit. Returning to a repository
 *   should not re-scan something a minute old, and a cache hit must not re-render the tree.
 * - `added` lives in localStorage: repositories pinned in this browser by someone who has not
 *   installed the App. A private-mode browser keeps them in memory and loses them, silently.
 * - `demo` marks the bundled dataset shown when the API cannot be reached. The banner says so,
 *   because a demo that looks like data is worse than an error state.
 *
 * Account, theme and toasts each live in their own small module with their own subscription -
 * none of them belong in this component's state.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  fetchRepositories,
  fetchReport,
  parseFullName,
  type Pass,
  type RepositoryListItem,
  type RepositoryReport,
} from "./api.js";
import {
  legacyPath,
  matchRoute,
  NO_QUERY,
  parseQuery,
  queryString,
  routeHref,
  routePath,
  type Query,
  type Route,
} from "./route.js";
import { APP_VERSION } from "./version";
import { MOCK_REPOSITORIES, mockListItem, mockReport } from "./mock.js";
import { assessmentOf } from "./model.js";
import { AddRepositoryForm } from "./components/AddRepository.js";
import { Mark } from "./components/Mark.js";
import { RepoSearch } from "./components/RepoSearch.js";
import { ErrorState, PinButton, Skeleton, Spinner, ThemeSwitch } from "./components/ui.js";
import { useTheme } from "./theme.js";
import {
  fetchLatest,
  scanAndWait,
  useAccount,
  type RepoRow,
  type ScanOutcome as ScanReport,
} from "./account.js";
import { ReportView } from "./views/Report.js";
import { PortfolioView } from "./views/Portfolio.js";
import { DirectoryView } from "./views/Directory.js";
import { CliApprovalView, ConnectView } from "./views/Connect.js";
import { Toaster } from "./components/Toaster.js";
import { CommandPalette } from "./components/CommandPalette.js";
import { ShortcutsModal } from "./components/ShortcutsModal.js";
import { announceScanResult, announceScanStart } from "./scan-feedback.js";
import { primeSounds } from "./sound.js";
import { installPointerGlow } from "./glow.js";

/** The rail is a shortcut, not an index: it shows what was scanned recently, newest first. The
 * Repositories page is the complete list. */
const RAIL_RECENT = 6;

/**
 * Recently scanned rail list.
 *
 * Public repositories are intentionally excluded from "Recently scanned" — they stay discoverable
 * through the Search bar above — so the rail remains focused on private repositories owned by the
 * signed-in GitHub account. Pinned private repositories stay ahead of recency order.
 */
function recentlyScanned(items: readonly RepositoryListItem[], pinned: readonly string[]) {
  const pinnedNames = new Set(pinned.map((fullName) => fullName.toLowerCase()));
  const rank = (fullName: string) => (pinnedNames.has(fullName.toLowerCase()) ? 0 : 1);
  return items
    .filter((item) => item.isPrivate)
    .flatMap((item) => {
      const latest = assessmentOf(item);
      return latest === null ? [] : [{ item, latest }];
    })
    .sort((a, b) => rank(a.item.fullName) - rank(b.item.fullName) || b.latest.createdAt.localeCompare(a.latest.createdAt))
    .slice(0, RAIL_RECENT);
}

const ADDED_KEY = "repo-doctor.added";
const PINNED_KEY = "repo-doctor.pinned";

/** The route the address bar names, reading a hash route from an older link as the path it became. */
function readRoute(): Route {
  const url = legacyPath(window.location.href) ?? window.location.href;
  const location = new URL(url, window.location.origin);
  return (
    matchRoute(location.pathname, location.hash, location.search) ?? {
      name: "portfolio",
      query: parseQuery(location.search),
    }
  );
}

function loadAdded(): string[] {
  try {
    const raw = localStorage.getItem(ADDED_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is string => typeof entry === "string" && parseFullName(entry) !== null,
    );
  } catch {
    return [];
  }
}

function saveAdded(list: string[]): void {
  try {
    localStorage.setItem(ADDED_KEY, JSON.stringify(list));
  } catch {
    // Private mode: the list stays in memory for this visit.
  }
}

/**
 * Pins are names, not positions: the list they order changes every scan, and an index into it would
 * point at a different repository next time. Stored the way the account spells the name, matched
 * case-insensitively, so a link typed in lower case still finds its pin.
 */
function loadPinned(): string[] {
  try {
    const raw = localStorage.getItem(PINNED_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is string => typeof entry === "string" && parseFullName(entry) !== null,
    );
  } catch {
    return [];
  }
}

function savePinned(list: string[]): void {
  try {
    localStorage.setItem(PINNED_KEY, JSON.stringify(list));
  } catch {
    // Private mode: the pins stay in memory for this visit.
  }
}

export default function App() {
  const [tracked, setTracked] = useState<RepositoryListItem[] | null>(null);
  const [demo, setDemo] = useState(false);
  const [added, setAdded] = useState<string[]>(() => loadAdded());
  const [pinned, setPinned] = useState<string[]>(() => loadPinned());
  const [route, setRoute] = useState<Route>(() => readRoute());
  const [navOpen, setNavOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const { theme, toggle: toggleTheme } = useTheme();
  const account = useAccount();
  const cache = useRef(new Map<string, RepositoryReport>());
  /** What the URL says the page is showing — a reading, a filter, an open dialog. */
  const query = route.query ?? NO_QUERY;
  /**
   * The sign-in outcome is read at first render and then kept in state: an effect clears the
   * parameter from the address bar (a result is not part of the page a link should share), so
   * reading it from `query` alone would flash the banner for one frame and lose the message.
   */
  const [connectNote, setConnectNote] = useState<"expired" | "failed" | null>(() => {
    const outcome = parseQuery(window.location.search).connect;
    return outcome === "expired" || outcome === "failed" ? outcome : null;
  });

  const boot = useCallback(async (silent = false) => {
    if (!silent) setTracked(null);
    setRefreshing(true);
    try {
      const list = await fetchRepositories();
      setTracked(list);
      setDemo(false);
    } catch {
      if (!silent) {
        setTracked(MOCK_REPOSITORIES);
        setDemo(true);
      }
    } finally {
      setRefreshing(false);
    }
  }, []);

  const refreshAll = useCallback(async () => {
    cache.current.clear();
    await boot(true);
    if (account.state.status === "connected") {
      await account.refresh().catch(() => undefined);
    }
  }, [boot, account]);

  useEffect(() => {
    void boot(false);
  }, [boot]);

  useEffect(() => {
    if (!autoRefresh) return;
    const id = window.setInterval(() => {
      void refreshAll();
    }, 60_000);
    return () => window.clearInterval(id);
  }, [autoRefresh, refreshAll]);

  /* One delegated listener for every link in the app. An anchor inside the dashboard already carries
     the right path, so this only has to stop the browser from reloading the document: a modified
     click, a middle click, an external href and a path this router does not own are all left alone. */
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented) return;
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target;
      const anchor = target instanceof Element ? target.closest("a") : null;
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (anchor.target !== "" && anchor.target !== "_self") return;
      if (anchor.hasAttribute("download") || anchor.getAttribute("rel") === "external") return;

      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      const next = matchRoute(url.pathname, url.hash, url.search);
      // A path this router does not own belongs to the server; swallowing it into the portfolio
      // would make every wrong link look like a working one.
      if (next === null) return;

      event.preventDefault();
      window.history.pushState(null, "", `${url.pathname}${url.search}${url.hash}`);
      setRoute(next);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  /* The back button, and the URL a reader edits by hand. */
  useEffect(() => {
    const onPop = () => setRoute(readRoute());
    window.addEventListener("popstate", onPop);
    // A hash route from before this router is rewritten once, on arrival, so the address bar stops
    // showing two schemes for the same page.
    const legacy = legacyPath(window.location.href);
    if (legacy !== null) window.history.replaceState(null, "", legacy);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  /**
   * A signed-in account is a second source of repositories. It comes first so a score from your own
   * installation wins over a public row of the same name, and so the dashboard is useful before
   * anything is public.
   */
  const accountItems = useMemo<RepositoryListItem[]>(() => {
    if (account.state.status !== "connected") return [];
    return account.state.me.installations.flatMap((installation) =>
      installation.repositories.map((repo) => {
        const pass = (repo.pass ?? "scheduled") as Pass;
        const summary =
          repo.score === null
            ? null
            : {
                pullNumber: null,
                headSha: "",
                commitSha: "",
                pass,
                score: repo.score,
                conclusion: repo.conclusion ?? "neutral",
                counts: repo.counts ?? { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
                findings: repo.findings ?? 0,
                createdAt: repo.scannedAt ?? new Date().toISOString(),
              };
        const isFullPass = pass === "scheduled" || pass === "manual" || pass === "local";
        return {
          owner: repo.owner,
          name: repo.name,
          fullName: repo.fullName,
          isPrivate: repo.isPrivate,
          latest: summary,
          latestScan: isFullPass ? summary : null,
        };
      }),
    );
  }, [account.state]);

  const repos = useMemo(() => {
    const merged = [...accountItems, ...(tracked ?? [])];
    const list = merged.filter(
      (item, index) =>
        merged.findIndex(
          (other) => other.fullName.toLowerCase() === item.fullName.toLowerCase(),
        ) === index,
    );
    const seen = new Set(list.map((item) => item.fullName.toLowerCase()));
    const extra = added
      .filter((fullName) => !seen.has(fullName.toLowerCase()))
      .map((fullName) => {
        if (demo) return mockListItem(fullName);
        const [owner = "", name = ""] = fullName.split("/");
        return { owner, name, fullName, isPrivate: false, latest: null, latestScan: null };
      });
    return [...list, ...extra];
  }, [tracked, added, demo, accountItems]);

  const recent = useMemo(() => recentlyScanned(repos, pinned), [repos, pinned]);

  const loadReport = useCallback(
    async (fullName: string): Promise<RepositoryReport> => {
      const key = fullName.toLowerCase();
      const cached = cache.current.get(key);
      if (cached) return cached;
      const [owner = "", name = ""] = fullName.split("/");
      const raw = demo
        ? mockReport(fullName)
        : await fetchReport(owner, name, { account: account.state.status === "connected" });
      cache.current.set(key, raw);
      return raw;
    },
    [demo, account.state.status],
  );

  const navigate = useCallback((next: Route) => {
    // `pushState` rather than `location.assign`: the page is not reloaded, and the history entry is
    // what makes the back button return to the previous page. The href is the address `readRoute`
    // would read back, query and section included, so nothing about the page is only in memory.
    window.history.pushState(null, "", routeHref(next));
    setRoute(next);
  }, []);

  /* Everything a panel toggles — an open dialog, a filtered ledger — is written to the address bar
     as well as to state, because the URL is what gets pasted. Read back from the live location
     rather than from `route.query`, which the panels that own their own key have already moved. */
  const patchQuery = useCallback(
    (patch: Partial<Query>) => {
      setRoute((current) => {
        const query: Query = { ...parseQuery(window.location.search), ...patch };
        // A spread of a union keeps the variant; the cast is only here because TypeScript widens
        // `name` while spreading it.
        return { ...current, query } as Route;
      });
    },
    [],
  );

  /* Global keyboard shortcuts: Cmd/Ctrl+K opens Command Palette, `?` toggles Shortcuts cheat sheet,
     and Escape closes modals. */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      const inInput =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable);

      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setShortcutsOpen(false);
        setPaletteOpen((current) => !current);
        return;
      }
      if (event.key === "?" && !inInput && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        setPaletteOpen(false);
        setShortcutsOpen((current) => !current);
        return;
      }
      if (event.key === "Escape") {
        patchQuery({ add: null });
        setPaletteOpen(false);
        setShortcutsOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [patchQuery]);

  /* A sign-in result belongs to the redirect that carried it: the banner keeps the message, the URL
     forgets it, so reloading the page does not replay a failure that is already over. Declared after
     `patchQuery` because its dependency array is read during render. */
  useEffect(() => {
    if (parseQuery(window.location.search).connect !== null) patchQuery({ connect: null });
  }, [patchQuery]);

  /* The dialog is a query parameter, not a boolean: `?add=acme/api` opens it with the field filled,
     and closing it puts the previous URL back rather than pushing an entry the back button reopens. */
  useEffect(() => {
    // The chart index records the section it jumped to with `replaceState`, which the route state
    // never sees; on the same page its fragment is kept rather than dropped.
    const samePage = window.location.pathname === routePath(route);
    const fragment =
      route.name === "report" && route.section === null && samePage ? window.location.hash : "";
    const query = queryString(route.query ?? NO_QUERY, new URLSearchParams(window.location.search));
    const href = `${routePath(route)}${query}${fragment}`;
    const live = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (href === live) return;
    window.history.replaceState(null, "", href);
  }, [route]);

  const open = useCallback(
    (fullName: string) => navigate({ name: "report", fullName, section: null }),
    [navigate],
  );

  /* One listener for the whole app, installed once, because the surfaces it lights are rendered by
     four different views and re-render on every scan. Attaching the tracking to each card would put
     a handler on every card that the pointer never visits. */
  useEffect(() => installPointerGlow(), []);

  /* Priming has to happen on the first gesture anywhere in the app — a scan finishes long after the
     click that started it, and by then the browser has decided whether this page may make noise. */
  useEffect(() => {
    const prime = () => primeSounds();
    window.addEventListener("pointerdown", prime, { once: true });
    window.addEventListener("keydown", prime, { once: true });
    return () => {
      window.removeEventListener("pointerdown", prime);
      window.removeEventListener("keydown", prime);
    };
  }, []);

  const addRepository = useCallback(
    async (typed: string): Promise<string | null> => {
      const dup = repos.some((item) => item.fullName.toLowerCase() === typed.toLowerCase());
      if (dup) return "That repository is already watched.";
      // What the API answers is the account's own spelling of the name — `Jivaansh-Yadav`, not the
      // case someone happened to type. Everything downstream (the rail, the route, the PDF) then
      // prints the name the way GitHub does.
      let fullName = typed;
      if (!demo) {
        const [owner = "", name = ""] = typed.split("/");
        try {
          const raw = await fetchReport(owner, name, {
            account: account.state.status === "connected",
          });
          fullName = raw.repository.fullName;
          cache.current.set(fullName.toLowerCase(), raw);
        } catch (error) {
          if (error instanceof ApiError && error.status === 404) {
            return "No reviews are stored for that repository. Install the App on it, or check the spelling.";
          }
          return "The API did not answer. Try again in a moment.";
        }
      }
      const next = [...added, fullName];
      setAdded(next);
      saveAdded(next);
      open(fullName);
      return null;
    },
    [account.state.status, added, demo, open, repos],
  );

  /* One pin per repository, toggled from the row it belongs to rather than from a settings list: the
     rail is where the repository goes missing, so the rail is where it is held. */
  const togglePin = useCallback((fullName: string) => {
    setPinned((current) => {
      const pinned_ = current.some((entry) => entry.toLowerCase() === fullName.toLowerCase());
      const next = pinned_
        ? current.filter((entry) => entry.toLowerCase() !== fullName.toLowerCase())
        : [...current, fullName];
      savePinned(next);
      return next;
    });
  }, []);

  const removeRepository = useCallback(
    (fullName: string) => {
      const next = added.filter((entry) => entry.toLowerCase() !== fullName.toLowerCase());
      setAdded(next);
      saveAdded(next);
      cache.current.delete(fullName.toLowerCase());
      // A pin on a repository that is no longer watched would have nothing to hold up.
      if (pinned.some((entry) => entry.toLowerCase() === fullName.toLowerCase())) {
        const kept = pinned.filter((entry) => entry.toLowerCase() !== fullName.toLowerCase());
        setPinned(kept);
        savePinned(kept);
      }
    },
    [added, pinned],
  );

  useEffect(() => {
    document.title =
      route.name === "report"
        ? `${route.fullName} · repo-doctor`
        : route.name === "directory"
          ? "Repositories · repo-doctor"
          : route.name === "connect"
            ? "Connect · repo-doctor"
            : route.name === "cli"
              ? "Approve a terminal · repo-doctor"
              : "Portfolio · repo-doctor";
  }, [route]);

  useEffect(() => {
    setNavOpen(false);
  }, [route]);

  return (
    <>
      <div className="atmosphere" aria-hidden="true" />
      <div className={`app${navOpen ? " is-nav-open" : ""}`}>
        <header className="mobile-bar">
          <button
            type="button"
            className="nav-toggle"
            aria-label="Sections"
            aria-expanded={navOpen}
            onClick={() => setNavOpen((open) => !open)}
          >
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
              <path
                d="M4 7h16M4 12h16M4 17h16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
              />
            </svg>
          </button>
          <a className="brand" href="/" aria-label="repo-doctor portfolio">
            <span className="brand-mark" aria-hidden="true">
              <Mark />
            </span>
            <span>
              repo-doctor
              <em>analytics</em>
            </span>
          </a>
          <ThemeSwitch theme={theme} onToggle={toggleTheme} />
        </header>

        <div className="rail-scrim" role="presentation" onClick={() => setNavOpen(false)} />

        <aside className="rail" id="sections">
          <a className="brand" href="/" aria-label="repo-doctor portfolio">
            <span className="brand-mark" aria-hidden="true">
              <Mark />
            </span>
            <span>
              repo-doctor
              <em>analytics</em>
            </span>
          </a>

          <nav className="rail-nav" aria-label="Sections">
            <a href="/" className={route.name === "portfolio" ? "is-active" : undefined}>
              Portfolio
            </a>
            <a
              href="/repositories"
              className={route.name === "directory" ? "is-active" : undefined}
            >
              Repositories
            </a>
            <a
              href="/connect"
              className={route.name === "connect" || route.name === "cli" ? "is-active" : undefined}
            >
              Connect
              {account.state.status === "connected" ? (
                <span
                  className={`rail-dot ${
                    account.state.me.installations.length === 0
                      ? "rail-dot--warn"
                      : "rail-dot--good"
                  }`}
                  aria-hidden="true"
                />
              ) : null}
            </a>
          </nav>

          <RepoSearch repos={repos} demo={demo} onOpen={open} />

          <button
            type="button"
            className="rail-palette-btn"
            onClick={() => setPaletteOpen(true)}
            title="Open Command Palette (⌘K / Ctrl+K)"
          >
            <span>Quick actions</span>
            <kbd>⌘K</kbd>
          </button>

          <div className="rail-section">
            <div className="rail-head">
              <span>Recently scanned</span>
              <span className="rail-count">{recent.length}</span>
            </div>
            {tracked === null ? (
              <Skeleton rows={4} />
            ) : recent.length === 0 ? (
              <p className="muted small rail-empty">
                {account.state.status === "connected"
                  ? "No private repositories scanned yet. Use Search above for public repo analytics."
                  : "Public repositories aren't listed here — use Search above, or connect GitHub for private repos."}
              </p>
            ) : (
              <ul className="rail-repos">
                {recent.map(({ item, latest }) => {
                  const tone = latest.score >= 90 ? "good" : latest.score >= 75 ? "warn" : "bad";
                  const active =
                    route.name === "report" &&
                    route.fullName.toLowerCase() === item.fullName.toLowerCase();
                  const isPinned = pinned.some(
                    (entry) => entry.toLowerCase() === item.fullName.toLowerCase(),
                  );
                  return (
                    <li key={item.fullName} className={`rail-item${active ? " is-active" : ""}`}>
                      <button
                        type="button"
                        className="rail-repo"
                        onClick={() => open(item.fullName)}
                      >
                        <span className={`rail-score tone-text-${tone}`}>{latest.score}</span>
                        <span className="rail-name">
                          <span className="rail-owner">{item.owner}/</span>
                          {item.name}
                        </span>
                        {latest.counts.critical > 0 ? (
                          <span
                            className="rail-critical"
                            title={`${latest.counts.critical} critical open`}
                          />
                        ) : null}
                      </button>
                      <PinButton
                        className="pin--rail"
                        fullName={item.fullName}
                        pinned={isPinned}
                        onToggle={togglePin}
                      />
                    </li>
                  );
                })}
              </ul>
            )}
            <button type="button" className="rail-add" onClick={() => patchQuery({ add: "" })}>
              <span aria-hidden="true">+</span> Add repository
            </button>
          </div>

          <div className="rail-foot">
            {account.state.status === "connected" ? (
              <a
                className="rail-user"
                href="/connect"
                title={`Signed in as ${account.state.me.user.login}`}
              >
                <img src={account.state.me.user.avatarUrl} alt="" width={20} height={20} />
                <span>{account.state.me.user.login}</span>
              </a>
            ) : (
              <a className="rail-signin" href="/connect">
                Connect GitHub
              </a>
            )}
            <ThemeSwitch theme={theme} onToggle={toggleTheme} />
            <button
              type="button"
              className="rail-help-btn"
              onClick={() => setShortcutsOpen(true)}
              title="Keyboard shortcuts (?)"
              aria-label="Keyboard shortcuts"
            >
              ?
            </button>
            <span className="rail-version">v{APP_VERSION}</span>
          </div>
        </aside>

        <main className="main">
          {connectNote !== null ? (
            <p className={`banner${connectNote === "failed" ? " banner--critical" : ""}`}>
              <strong>
                {connectNote === "expired"
                  ? "That sign-in link had expired"
                  : "GitHub sign-in did not finish"}
              </strong>
              —{" "}
              {connectNote === "expired"
                ? "a sign-in link is good for ten minutes. Nothing is broken; start it again."
                : "the request was cancelled or GitHub could not be reached."}{" "}
              <a href="/connect">Try again</a>
              <button type="button" className="link" onClick={() => setConnectNote(null)}>
                Dismiss
              </button>
            </p>
          ) : null}

          {demo ? (
            <p className="banner">
              <strong>Sample data</strong> — the API could not be reached, so this is the bundled
              demo estate. <a href="/connect">Connect GitHub</a> to read your own repositories.
            </p>
          ) : null}

          {tracked === null ? (
            <div className="report-loading">
              <Spinner label="Reading the estate" />
              <Skeleton rows={6} />
            </div>
          ) : route.name === "portfolio" ? (
            <PortfolioView
              repos={repos}
              loadReport={loadReport}
              onOpen={open}
              onAdd={() => patchQuery({ add: "" })}
              onConnect={() => navigate({ name: "connect" })}
              onRefresh={() => void refreshAll()}
              autoRefresh={autoRefresh}
              onToggleAutoRefresh={() => setAutoRefresh((current) => !current)}
              refreshing={refreshing}
              onScan={
                account.state.status === "connected"
                  ? async (fullName) => {
                      announceScanStart();
                      const outcome = await scanAndWait(fullName).catch(
                        (error: unknown): ScanReport => ({
                          state: "failed",
                          message:
                            error instanceof Error ? error.message : "the scan did not start",
                        }),
                      );
                      await account.refresh();
                      announceScanResult(fullName, outcome);
                      return outcome;
                    }
                  : undefined
              }
            />
          ) : route.name === "connect" ? (
            <ConnectView account={account} onOpen={open} />
          ) : route.name === "cli" ? (
            <CliApprovalView account={account} />
          ) : route.name === "directory" ? (
            <DirectoryView
              repos={repos}
              added={added}
              pinned={pinned}
              demo={demo}
              onAdd={addRepository}
              onRemove={removeRepository}
              onPin={togglePin}
              onOpen={open}
            />
          ) : (
            <ReportRoute
              fullName={route.fullName}
              section={route.section}
              loadReport={loadReport}
              demo={demo}
              onBack={() => navigate({ name: "portfolio" })}
              onClearCache={() => cache.current.delete(route.fullName.toLowerCase())}
              onScan={
                account.state.status === "connected" && !demo
                  ? async () => {
                      // The cached report is the "nothing stored" answer this button exists to replace.
                      cache.current.delete(route.fullName.toLowerCase());
                      announceScanStart();
                      const outcome = await scanAndWait(route.fullName).catch(
                        (error: unknown): ScanReport => ({
                          state: "failed",
                          message:
                            error instanceof Error ? error.message : "the scan did not start",
                        }),
                      );
                      cache.current.delete(route.fullName.toLowerCase());
                      await account.refresh();
                      announceScanResult(route.fullName, outcome);
                      return outcome;
                    }
                  : undefined
              }
            />
          )}
        </main>

        {query.add !== null ? (
          <div className="modal-backdrop" role="presentation" onClick={() => patchQuery({ add: null })}>
            <div
              className="modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby="add-title"
              onClick={(event) => event.stopPropagation()}
            >
              <h2 id="add-title">Add a repository</h2>
              <p className="muted">
                {demo
                  ? "Sample mode: type any owner/name and a sample report is generated for it."
                  : "Only repositories the App can see have reports. Private ones are hidden from the public API."}
              </p>
              <AddRepositoryForm
                key={query.add}
                onAdd={addRepository}
                initial={query.add}
                label="Add and open"
                hint="owner/name or GitHub URL"
              />
              <button
                type="button"
                className="link modal-close"
                onClick={() => patchQuery({ add: null })}
              >
                Close
              </button>
            </div>
          </div>
        ) : null}
      </div>
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        repos={repos}
        theme={theme}
        onNavigate={(page) => navigate({ name: page })}
        onOpenRepo={open}
        onToggleTheme={toggleTheme}
        onAddRepo={() => patchQuery({ add: "" })}
        onRefresh={() => void refreshAll()}
        onOpenShortcuts={() => setShortcutsOpen(true)}
      />
      <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      <Toaster />
    </>
  );
}

function ReportRoute({
  fullName,
  section,
  loadReport,
  demo,
  onBack,
  onClearCache,
  onScan,
}: {
  fullName: string;
  /** A section of the report named in the URL, for a link that was shared or bookmarked. */
  section: string | null;
  loadReport: (fullName: string) => Promise<RepositoryReport>;
  demo: boolean;
  onBack: () => void;
  onClearCache: () => void;
  /** Ask for a scan of this repository, when the account covers it. */
  onScan?: () => Promise<ScanReport>;
}) {
  const [state, setState] = useState<
    | { status: "loading" }
    | { status: "ready"; raw: RepositoryReport }
    | { status: "error"; message: string }
  >({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [scanning, setScanning] = useState<"idle" | "running" | "failed" | "partial">("idle");
  const [scanNote, setScanNote] = useState<string | null>(null);
  const [storedCaveat, setStoredCaveat] = useState<string | null>(null);

  // A partial or failed pass belongs to the score that was stored, not to the moment someone
  // clicked scan: whoever opens the route later still deserves to know the tree was not read whole.
  useEffect(() => {
    if (!onScan) return; // sample mode, or signed out: there is no per-person scan state to read
    let alive = true;
    fetchLatest(fullName)
      .then((latest: RepoRow | null) => {
        if (alive) setStoredCaveat(latest?.scanStatus ? latest.scanStatus.message : null);
      })
      .catch(() => {
        if (alive) setStoredCaveat(null);
      });
    return () => {
      alive = false;
    };
  }, [fullName, onScan, attempt]);

  useEffect(() => {
    let alive = true;
    setState({ status: "loading" });
    loadReport(fullName)
      .then((raw) => {
        if (alive) setState({ status: "ready", raw });
      })
      .catch((error: unknown) => {
        if (!alive) return;
        const status = error instanceof ApiError ? error.status : 0;
        const message =
          status === 401 || status === 403
            ? "Private repository analytics are only visible to the repository owner signed in with GitHub."
            : status === 404
              ? "No public reviews are stored for this repository. If it is private, sign in with the repository owner's GitHub account."
              : "The report could not be loaded.";
        setState({ status: "error", message });
      });
    return () => {
      alive = false;
    };
  }, [fullName, loadReport, attempt]);

  if (state.status === "loading") {
    return (
      <div className="report-loading">
        <Spinner label={`Reading ${fullName}`} />
        <Skeleton rows={4} />
      </div>
    );
  }

  if (state.status === "error") {
    return <ErrorState message={state.message} onRetry={() => setAttempt((count) => count + 1)} />;
  }

  if (state.raw.reviews.length === 0) {
    return (
      <div className="report">
        <nav className="crumbs" aria-label="Breadcrumb">
          <button type="button" className="link" onClick={onBack}>
            Portfolio
          </button>
          <span aria-hidden="true">/</span>
          <span className="mono">{fullName}</span>
        </nav>
        <h1>{fullName}</h1>
        <div className="state">
          <p className="state-title">No scans yet</p>
          <p className="muted">
            {onScan === undefined
              ? "This repository is watched, but no review has been stored. Open a pull request or wait for the scheduled scan."
              : "Nothing has been stored for this repository yet. A scan reads the default branch now — it takes about half a minute."}
          </p>
          {onScan === undefined ? null : (
            <span className="state-actions">
              <button
                type="button"
                className="button"
                disabled={scanning === "running"}
                onClick={() => {
                  setScanning("running");
                  setScanNote(null);
                  void onScan()
                    .then((outcome) => {
                      setScanNote(outcome.message);
                      if (outcome.state === "scored") {
                        setScanning("idle");
                        setAttempt((count) => count + 1);
                        return;
                      }
                      // A partial scan still stored a score: show it, and say what it missed.
                      setScanning(outcome.state === "partial" ? "partial" : "failed");
                      if (outcome.state === "partial") setAttempt((count) => count + 1);
                    })
                    .catch((error: unknown) => {
                      setScanNote(error instanceof Error ? error.message : null);
                      setScanning("failed");
                    });
                }}
              >
                {scanning === "running" ? "Scanning…" : "Scan now"}
              </button>
              {scanning === "failed" || scanning === "partial" ? (
                <span className="muted small">
                  {scanNote ?? "That scan did not finish. Try again in a moment."}
                </span>
              ) : null}
            </span>
          )}
        </div>
      </div>
    );
  }

  return (
    <ReportView
      raw={state.raw}
      demo={demo}
      section={section}
      onBack={onBack}
      onRefresh={() => {
        onClearCache();
        setAttempt((count) => count + 1);
      }}
      caveat={scanNote ?? storedCaveat}
    />
  );
}
