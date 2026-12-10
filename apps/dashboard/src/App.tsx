/**
 * The shell: the rail, the hash route, and the one fetch that fills both.
 *
 * There is no router dependency. A route is a hash - `#/` portfolio, `#/r/owner/name` report,
 * `#/repositories` directory, `#/connect`, `#/cli` - read by `parseRoute` and written by `routeHash`.
 * That is what makes a report a URL somebody can paste, and why the back button works without a
 * history model of our own.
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
 * Account, theme, sound and toasts each live in their own small module with their own subscription -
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
import { APP_VERSION } from "./version";
import { MOCK_REPOSITORIES, mockListItem, mockReport } from "./mock.js";
import { assessmentOf } from "./model.js";
import { AddRepositoryForm } from "./components/AddRepository.js";
import { Mark } from "./components/Mark.js";
import { ErrorState, PinButton, Skeleton, Spinner } from "./components/ui.js";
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
import { announceScanResult, announceScanStart } from "./scan-feedback.js";
import { primeSounds, soundEnabled, subscribeSound, toggleSound } from "./sound.js";
import { installPointerGlow } from "./glow.js";

/** The rail is a shortcut, not an index: it shows what was scanned recently, newest first. The
 * Repositories page is the complete list. */
const RAIL_RECENT = 6;

/**
 * Pinning is what the recency order cannot do.
 *
 * A six-row list sorted by scan time is a good answer to "what did I just look at" and a bad answer
 * to "where is the repository I am working on": scan anything else and the one you care about slides
 * out of the rail. A pinned repository is held above the list and does not count against its order —
 * it is still in the list, it just stopped being the newest thing in it.
 *
 * Order inside each group is unchanged, so the rail still reads newest-first; the only difference is
 * that pinned rows come first. Pinning more than six is allowed and simply fills the rail with them,
 * which is a decision a reader made on purpose.
 */
function recentlyScanned(items: readonly RepositoryListItem[], pinned: readonly string[]) {
  const pinnedNames = new Set(pinned.map((fullName) => fullName.toLowerCase()));
  const rank = (fullName: string) => (pinnedNames.has(fullName.toLowerCase()) ? 0 : 1);
  return items
    .flatMap((item) => {
      const latest = assessmentOf(item);
      return latest === null ? [] : [{ item, latest }];
    })
    .sort((a, b) => rank(a.item.fullName) - rank(b.item.fullName) || b.latest.createdAt.localeCompare(a.latest.createdAt))
    .slice(0, RAIL_RECENT);
}

type Route =
  | { name: "portfolio" }
  | { name: "directory" }
  | { name: "connect" }
  | { name: "cli" }
  /** `section` is the part of the report to land on: `#/r/owner/name#findings`. */
  | { name: "report"; fullName: string; section: string | null };

const ADDED_KEY = "repo-doctor.added";
const PINNED_KEY = "repo-doctor.pinned";

function parseRoute(hash: string): Route {
  // Everything after the second `#` is a section of the page the first one routes to. Splitting here
  // keeps `#/r/owner/name#findings` a report route instead of an unknown one.
  const [rawPath = "", rawSection = ""] = hash.replace(/^#\/?/, "").split("#");
  const clean = rawPath.replace(/\/$/, "");
  const section = rawSection === "" ? null : rawSection;
  if (clean === "" || clean === "portfolio") return { name: "portfolio" };
  if (clean === "repositories" || clean === "directory") return { name: "directory" };
  if (clean === "connect") return { name: "connect" };
  if (clean === "cli") return { name: "cli" };
  const match = /^r\/([^/]+)\/([^/]+)$/.exec(clean);
  if (match?.[1] && match[2])
    return {
      name: "report",
      fullName: `${decodeURIComponent(match[1])}/${decodeURIComponent(match[2])}`,
      section,
    };
  return { name: "portfolio" };
}

function routeHash(route: Route): string {
  if (route.name === "directory") return "#/repositories";
  if (route.name === "connect") return "#/connect";
  if (route.name === "cli") return "#/cli";
  if (route.name === "report") return `#/r/${route.fullName}`;
  return "#/";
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
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));
  const [dialogOpen, setDialogOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const { theme, toggle: toggleTheme } = useTheme();
  const account = useAccount();
  const cache = useRef(new Map<string, RepositoryReport>());

  const boot = useCallback(async () => {
    setTracked(null);
    try {
      const list = await fetchRepositories();
      setTracked(list);
      setDemo(false);
    } catch {
      setTracked(MOCK_REPOSITORIES);
      setDemo(true);
    }
  }, []);

  useEffect(() => {
    void boot();
  }, [boot]);

  useEffect(() => {
    const onHash = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener("hashchange", onHash);
    if (window.location.hash === "") window.history.replaceState(null, "", "#/");
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDialogOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /**
   * A signed-in account is a second source of repositories. It comes first so a score from your own
   * installation wins over a public row of the same name, and so the dashboard is useful before
   * anything is public.
   */
  const accountItems = useMemo<RepositoryListItem[]>(() => {
    if (account.state.status !== "connected") return [];
    return account.state.me.installations.flatMap((installation) =>
      installation.repositories.map((repo) => ({
        owner: repo.owner,
        name: repo.name,
        fullName: repo.fullName,
        isPrivate: repo.isPrivate,
        latest:
          repo.score === null
            ? null
            : {
                pullNumber: null,
                headSha: "",
                commitSha: "",
                pass: (repo.pass ?? "scheduled") as Pass,
                score: repo.score,
                conclusion: repo.conclusion ?? "neutral",
                counts: repo.counts ?? { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
                findings: repo.findings ?? 0,
                createdAt: repo.scannedAt ?? new Date().toISOString(),
              },
        latestScan: null,
      })),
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
    window.location.hash = routeHash(next);
    setRoute(next);
    setDialogOpen(false);
  }, []);

  const open = useCallback(
    (fullName: string) => navigate({ name: "report", fullName, section: null }),
    [navigate],
  );

  /* Sound is a preference with one consumer: the scan outcome. It lives here because the toggle that
     owns it is in the rail foot, and priming has to happen on the first gesture anywhere in the app —
     a scan finishes long after the click that started it, and by then the browser has decided whether
     this page may make noise. */
  const [sound, setSound] = useState(soundEnabled);

  useEffect(() => subscribeSound(() => setSound(soundEnabled)), []);

  /* One listener for the whole app, installed once, because the surfaces it lights are rendered by
     four different views and re-render on every scan. Attaching the tracking to each card would put
     a handler on every card that the pointer never visits. */
  useEffect(() => installPointerGlow(), []);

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
          <a className="brand" href="#/" aria-label="repo-doctor portfolio">
            <span className="brand-mark" aria-hidden="true">
              <Mark />
            </span>
            <span>
              repo-doctor
              <em>analytics</em>
            </span>
          </a>
          <button
            type="button"
            className="theme-toggle"
            onClick={toggleTheme}
            aria-label="Switch theme"
          >
            {theme === "dark" ? "Light" : "Dark"}
          </button>
        </header>

        <div className="rail-scrim" role="presentation" onClick={() => setNavOpen(false)} />

        <aside className="rail" id="sections">
          <a className="brand" href="#/" aria-label="repo-doctor portfolio">
            <span className="brand-mark" aria-hidden="true">
              <Mark />
            </span>
            <span>
              repo-doctor
              <em>analytics</em>
            </span>
          </a>

          <nav className="rail-nav" aria-label="Sections">
            <a href="#/" className={route.name === "portfolio" ? "is-active" : undefined}>
              Portfolio
            </a>
            <a
              href="#/repositories"
              className={route.name === "directory" ? "is-active" : undefined}
            >
              Repositories
            </a>
            <a
              href="#/connect"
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

          <div className="rail-section">
            <div className="rail-head">
              <span>Recently scanned</span>
              <span className="rail-count">{recent.length}</span>
            </div>
            {tracked === null ? (
              <Skeleton rows={5} />
            ) : recent.length === 0 ? (
              <p className="muted small rail-empty">
                {repos.length === 0
                  ? "Nothing yet."
                  : "Nothing scanned yet — open a repository to run the first pass."}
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
            <button type="button" className="rail-add" onClick={() => setDialogOpen(true)}>
              <span aria-hidden="true">+</span> Add repository
            </button>
          </div>

          <div className="rail-foot">
            {account.state.status === "connected" ? (
              <a
                className="rail-user"
                href="#/connect"
                title={`Signed in as ${account.state.me.user.login}`}
              >
                <img src={account.state.me.user.avatarUrl} alt="" width={20} height={20} />
                <span>{account.state.me.user.login}</span>
              </a>
            ) : (
              <a className="rail-signin" href="#/connect">
                Connect GitHub
              </a>
            )}
            <div className="rail-foot-row">
              <span
                className={`badge ${tracked === null ? "badge--idle" : demo ? "badge--warn" : "badge--good"}`}
              >
                {tracked === null ? "Reading" : demo ? "Sample data" : "Live"}
              </span>
              <span className="rail-foot-end">
                <span className="muted small">v{APP_VERSION}</span>
                <button
                  type="button"
                  className="theme-toggle sound-toggle"
                  onClick={toggleSound}
                  aria-pressed={sound}
                  aria-label={sound ? "Mute scan sounds" : "Unmute scan sounds"}
                  title={sound ? "Scan sounds are on" : "Scan sounds are off"}
                >
                  {sound ? (
                    <svg viewBox="0 0 16 16" aria-hidden="true">
                      <path d="M3 6.2h2.1L8.4 3.6v8.8L5.1 9.8H3z" />
                      <path d="M10.6 5.9a3.2 3.2 0 0 1 0 4.2" />
                      <path d="M12.4 4.2a5.6 5.6 0 0 1 0 7.6" />
                    </svg>
                  ) : (
                    <svg viewBox="0 0 16 16" aria-hidden="true">
                      <path d="M3 6.2h2.1L8.4 3.6v8.8L5.1 9.8H3z" />
                      <path d="M11 6.4l3.4 3.4M14.4 6.4L11 9.8" />
                    </svg>
                  )}
                </button>
                <button
                  type="button"
                  className="theme-toggle"
                  onClick={toggleTheme}
                  aria-label="Switch theme"
                >
                  {theme === "dark" ? "Light" : "Dark"}
                </button>
              </span>
            </div>
          </div>
        </aside>

        <main className="main">
          {demo ? (
            <p className="banner">
              <strong>Sample data</strong> — the API could not be reached, so this is the bundled
              demo estate. <a href="#/connect">Connect GitHub</a> to read your own repositories.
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
              onAdd={() => setDialogOpen(true)}
              onConnect={() => navigate({ name: "connect" })}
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

        {dialogOpen ? (
          <div className="modal-backdrop" role="presentation" onClick={() => setDialogOpen(false)}>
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
                onAdd={addRepository}
                label="Add and open"
                hint="owner/name or GitHub URL"
              />
              <button
                type="button"
                className="link modal-close"
                onClick={() => setDialogOpen(false)}
              >
                Close
              </button>
            </div>
          </div>
        ) : null}
      </div>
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
  onScan,
}: {
  fullName: string;
  /** A section of the report named in the URL, for a link that was shared or bookmarked. */
  section: string | null;
  loadReport: (fullName: string) => Promise<RepositoryReport>;
  demo: boolean;
  onBack: () => void;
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
        const message =
          error instanceof ApiError && error.status === 404
            ? "No reviews are stored for this repository yet. The App reads it only once it is installed here, and the first scan has to run."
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
    return <ErrorState message={state.message} onRetry={() => window.location.reload()} />;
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
      caveat={scanNote ?? storedCaveat}
    />
  );
}
