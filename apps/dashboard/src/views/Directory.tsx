import { useMemo, useState } from "react";
import { assessmentOf, riskOf } from "../model.js";
import type { RepositoryListItem } from "../api.js";
import { relativeTime, shortSha } from "../format.js";
import { Card, EmptyState, MicroLabel, Pill, PinButton } from "../components/ui.js";
import { GradeBadge, ScoreBar } from "../components/charts.js";
import { AddRepositoryForm, GitHubImport } from "../components/AddRepository.js";

type VisibilityFilter = "all" | "public" | "private";
type DirectorySort = "name" | "risk" | "score-asc" | "score-desc" | "findings-desc" | "recent";

export function DirectoryView({
  repos,
  added,
  pinned,
  demo,
  onAdd,
  onRemove,
  onPin,
  onOpen,
}: {
  repos: RepositoryListItem[];
  added: string[];
  pinned: string[];
  demo: boolean;
  onAdd: (fullName: string) => Promise<string | null>;
  onRemove: (fullName: string) => void;
  onPin: (fullName: string) => void;
  onOpen: (fullName: string) => void;
}) {
  const watched = new Set(repos.map((item) => item.fullName.toLowerCase()));
  const addedSet = new Set(added.map((name) => name.toLowerCase()));
  const pinnedSet = new Set(pinned.map((name) => name.toLowerCase()));

  const [query, setQuery] = useState("");
  const [visibility, setVisibility] = useState<VisibilityFilter>("all");
  const [sortOrder, setSortOrder] = useState<DirectorySort>("name");

  const visibleRepos = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = repos.filter((item) => {
      if (visibility === "public" && item.isPrivate) return false;
      if (visibility === "private" && !item.isPrivate) return false;
      if (needle === "") return true;
      return item.fullName.toLowerCase().includes(needle);
    });

    return [...filtered].sort((a, b) => {
      const al = assessmentOf(a);
      const bl = assessmentOf(b);
      switch (sortOrder) {
        case "risk":
          return riskOf(b) - riskOf(a) || a.fullName.localeCompare(b.fullName);
        case "score-asc":
          return (al?.score ?? 101) - (bl?.score ?? 101) || a.fullName.localeCompare(b.fullName);
        case "score-desc":
          return (bl?.score ?? -1) - (al?.score ?? -1) || a.fullName.localeCompare(b.fullName);
        case "findings-desc":
          return (bl?.findings ?? -1) - (al?.findings ?? -1) || a.fullName.localeCompare(b.fullName);
        case "recent":
          return (bl?.createdAt ?? "").localeCompare(al?.createdAt ?? "") || a.fullName.localeCompare(b.fullName);
        case "name":
        default:
          return a.fullName.localeCompare(b.fullName);
      }
    });
  }, [repos, query, visibility, sortOrder]);

  return (
    <div className="directory">
      <header className="page-head">
        <div>
          <MicroLabel>Coverage</MicroLabel>
          <h1 className="page-title">Repositories</h1>
          <p className="lede">
            Every repository this dashboard watches: the ones the App is installed on, plus anything added here by
            hand.
          </p>
        </div>
        <div className="page-actions">
          <Pill tone={demo ? "warn" : "good"}>{demo ? "Sample mode" : "Live"}</Pill>
          <span className="muted small">{repos.length} watched</span>
        </div>
      </header>

      {repos.length === 0 ? (
        <EmptyState
          title="No repositories yet"
          hint="Add one by name below, or import the repositories your GitHub token can see."
        />
      ) : (
        <Card
          title="Watched"
          subtitle="Search, filter, and sort every repository you can inspect."
          action={
            <span className="muted small">
              {visibleRepos.length} of {repos.length} shown
            </span>
          }
          padded={false}
          scroll
        >
          <div className="toolbar-controls toolbar-controls--inset">
            <div className="toolbar-group" role="group" aria-label="Filter by visibility">
              {(["all", "public", "private"] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  className={`seg-btn${visibility === option ? " is-active" : ""}`}
                  aria-pressed={visibility === option}
                  onClick={() => setVisibility(option)}
                >
                  {option === "all" ? "All" : option === "public" ? "Public" : "Private"}
                </button>
              ))}
            </div>
            <div className="toolbar-end">
              <label className="toolbar-search">
                <span className="sr-only">Search repositories</span>
                <input
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search owner/repo…"
                />
              </label>
              <label className="toolbar-select">
                <span className="sr-only">Sort repositories</span>
                <select
                  value={sortOrder}
                  onChange={(event) => setSortOrder(event.target.value as DirectorySort)}
                  aria-label="Sort directory"
                >
                  <option value="name">Sort: Name A–Z</option>
                  <option value="risk">Sort: Highest risk</option>
                  <option value="score-asc">Sort: Score (lowest first)</option>
                  <option value="score-desc">Sort: Score (highest first)</option>
                  <option value="findings-desc">Sort: Most findings</option>
                  <option value="recent">Sort: Recently scanned</option>
                </select>
              </label>
            </div>
          </div>
          <div className="table-scroll">
            <table className="table directory-table">
              <thead>
                <tr>
                  <th scope="col">Repository</th>
                  <th scope="col">Score</th>
                  <th scope="col">Open</th>
                  <th scope="col">Last scan</th>
                  <th scope="col" aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {visibleRepos.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="muted small table-empty-cell">
                      No repositories match that search.
                    </td>
                  </tr>
                ) : null}
                {visibleRepos.map((item) => {
                    const latest = assessmentOf(item);
                    return (
                      <tr key={item.fullName}>
                        <td>
                          <button type="button" className="repo-link" onClick={() => onOpen(item.fullName)}>
                            <span className="repo-owner">{item.owner}/</span>
                            {item.name}
                          </button>
                          {addedSet.has(item.fullName.toLowerCase()) ? <span className="lock">added</span> : null}
                          {item.isPrivate ? <span className="lock">private</span> : null}
                        </td>
                        <td>
                          {latest ? (
                            <div className="score-cell">
                              <GradeBadge score={latest.score} />
                              <ScoreBar score={latest.score} />
                              <span className="score-number">{latest.score}</span>
                            </div>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                        <td>
                          {latest ? (
                            latest.findings === 0 ? (
                              <span className="muted">clean</span>
                            ) : (
                              <span className="tone-text-warn">{latest.findings}</span>
                            )
                          ) : (
                            <span className="muted">not scanned</span>
                          )}
                        </td>
                        <td className="nowrap">
                          {latest ? (
                            <span title={new Date(latest.createdAt).toISOString()}>
                              {relativeTime(latest.createdAt)}
                              {latest.commitSha ? (
                                <>
                                  {" · "}
                                  <span className="mono">{shortSha(latest.commitSha)}</span>
                                </>
                              ) : null}
                            </span>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                        <td className="num nowrap">
                          <PinButton
                            className="pin--row"
                            fullName={item.fullName}
                            pinned={pinnedSet.has(item.fullName.toLowerCase())}
                            onToggle={onPin}
                          />
                          <button type="button" className="row-go" onClick={() => onOpen(item.fullName)} aria-label={`Open ${item.fullName}`}>
                            →
                          </button>
                          {addedSet.has(item.fullName.toLowerCase()) ? (
                            <button
                              type="button"
                              className="link link--danger"
                              onClick={() => onRemove(item.fullName)}
                              aria-label={`Remove ${item.fullName}`}
                            >
                              remove
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <div className="split split--even">
        <Card
          title="Add by name"
          subtitle={
            demo
              ? "Sample mode: any owner/name produces a sample six-month history you can explore."
              : "The repository has to be installed with the App before a report exists."
          }
        >
          <AddRepositoryForm onAdd={onAdd} />
          <p className="muted small card-note">
            Repositories added here belong to this browser. Nothing is sent anywhere until you open the report.
          </p>
        </Card>

        <Card title="Coverage" subtitle="Why a repository might be missing">
          <ul className="notes">
            <li>
              <strong>Only what the App can see.</strong> The public API lists repositories the GitHub App is installed
              on and that the owner has made public.
            </li>
            <li>
              <strong>Private repositories stay private.</strong> They are hidden from the public API even when added
              by name.
            </li>
            <li>
              <strong>Risk is read from the last full scan.</strong> A pull request scores a diff; it cannot tell you
              the branch is clean.
            </li>
            <li>
              <strong>{repos.filter((item) => riskOf(item) === 0).length}</strong> repositories currently carry no
              measurable risk.
            </li>
          </ul>
        </Card>
      </div>

      <GitHubImport watched={watched} onAdd={onAdd} />
    </div>
  );
}
