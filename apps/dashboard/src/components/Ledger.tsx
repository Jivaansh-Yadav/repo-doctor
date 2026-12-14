import { useDeferredValue, useMemo, useState } from "react";
import type { Severity } from "../api.js";
import type { LedgerFinding } from "../model.js";
import { SEVERITIES, SEVERITY_LABEL } from "../model.js";
import { relativeTime, shortSha } from "../format.js";
import { SeverityDot } from "./ui.js";
import { CopyButton } from "./Copy.js";
import { findingsTableMarkdown } from "../markdown.js";
import { useQueryValue } from "../url-state.js";

type Filter = Severity | "all";
type LedgerSort = "severity" | "rule" | "path" | "oldest" | "newest";

const SEVERITY_RANK: Readonly<Record<Severity, number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

/**
 * How many rows the table will commit at once. A whole-repository scan can carry thousands of
 * findings; rendering all of them on every keystroke is what turns a search box into a lag, and no
 * one reads past the first screen of a filtered list anyway. The count below the table says how many
 * were held back, so the limit is never a lie about what the scan found.
 */
const ROW_LIMIT = 200;

export interface LedgerScope {
  label: string;
  /** Optional commit SHA to match against finding commitSha or matching review findings. */
  sha?: string;
  /** Optional explicit finding IDs belonging to the selected commit/PR/branch review(s). */
  findingIds?: readonly string[];
}

export function Ledger({
  findings,
  scope = null,
  onClearScope,
}: {
  findings: LedgerFinding[];
  scope?: LedgerScope | null;
  onClearScope?: () => void;
}) {
  /* Both the severity filter and the search box are in the URL, because a filtered ledger is the
     thing one person hands another — "the critical ones" is a link, not a set of instructions. The
     hook writes with `replaceState`, so a keystroke does not become a history entry. */
  const [filter, setFilter] = useQueryValue("sev", "all" as Filter);
  const [query, setQuery] = useQueryValue("q", "");
  const [sortBy, setSortBy] = useState<LedgerSort>("severity");

  /* The box paints at the speed of the keyboard; the table catches up in a transition React can
     interrupt. Without this, every keystroke waits for a filter and a commit of the full result. */
  const deferredQuery = useDeferredValue(query);

  const scopedFindings = useMemo(() => {
    if (scope === null) return findings;
    const idSet = scope.findingIds ? new Set(scope.findingIds) : null;
    const targetSha = scope.sha?.toLowerCase();
    return findings.filter((finding) => {
      if (idSet !== null && idSet.has(finding.id)) return true;
      if (targetSha && finding.commitSha.toLowerCase().startsWith(targetSha)) return true;
      return false;
    });
  }, [findings, scope]);

  const counts = useMemo(() => {
    const map = new Map<Filter, number>([["all", scopedFindings.length]]);
    for (const severity of SEVERITIES) {
      map.set(severity, scopedFindings.filter((finding) => finding.severity === severity).length);
    }
    return map;
  }, [scopedFindings]);

  const visible = useMemo(() => {
    const needle = deferredQuery.trim().toLowerCase();
    const filtered = scopedFindings.filter((finding) => {
      if (filter !== "all" && finding.severity !== filter) return false;
      if (needle === "") return true;
      return (
        finding.rule.toLowerCase().includes(needle) ||
        finding.title.toLowerCase().includes(needle) ||
        finding.path.toLowerCase().includes(needle)
      );
    });

    return [...filtered].sort((a, b) => {
      switch (sortBy) {
        case "rule":
          return a.rule.localeCompare(b.rule) || a.path.localeCompare(b.path) || a.line - b.line;
        case "path":
          return a.path.localeCompare(b.path) || a.line - b.line;
        case "oldest":
          return a.firstSeen.localeCompare(b.firstSeen);
        case "newest":
          return b.firstSeen.localeCompare(a.firstSeen);
        case "severity":
        default:
          return (
            SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
            a.rule.localeCompare(b.rule) ||
            a.path.localeCompare(b.path) ||
            a.line - b.line
          );
      }
    });
  }, [scopedFindings, filter, deferredQuery, sortBy]);

  const shown = visible.length > ROW_LIMIT ? visible.slice(0, ROW_LIMIT) : visible;

  if (findings.length === 0) {
    return (
      <div className="rx-empty">
        <p className="state-title">Nothing open</p>
        <p className="muted">The last full scan found nothing to fix. This is what a clean report looks like.</p>
      </div>
    );
  }

  return (
    <div className="ledger">
      {scope !== null ? (
        <div className="ledger-scope" role="status">
          <span>
            Filtered from analytics: <strong className="mono">{scope.label}</strong> ({scopedFindings.length}{" "}
            {scopedFindings.length === 1 ? "finding" : "findings"})
          </span>
          {onClearScope ? (
            <button type="button" className="link small" onClick={onClearScope}>
              Show all findings ×
            </button>
          ) : null}
        </div>
      ) : null}
      <div className="ledger-tools">
        <div className="chips" role="group" aria-label="Filter by severity">
          {(["all", ...SEVERITIES] as Filter[]).map((option) => {
            const count = counts.get(option) ?? 0;
            if (option !== "all" && count === 0) return null;
            return (
              <button
                key={option}
                type="button"
                className={`chip${filter === option ? " is-active" : ""}`}
                onClick={() => setFilter(option)}
                aria-pressed={filter === option}
              >
                {option === "all" ? "All" : SEVERITY_LABEL[option]}
                <span className="chip-count">{count}</span>
              </button>
            );
          })}
        </div>
        <div className="ledger-tools-end">
          <label className="toolbar-select">
            <span className="sr-only">Sort findings</span>
            <select
              value={sortBy}
              onChange={(event) => setSortBy(event.target.value as LedgerSort)}
              aria-label="Sort findings"
            >
              <option value="severity">Sort: Severity</option>
              <option value="rule">Sort: Rule ID</option>
              <option value="path">Sort: File path</option>
              <option value="oldest">Sort: Oldest first</option>
              <option value="newest">Sort: Newest first</option>
            </select>
          </label>
          <label className="search">
            <span className="sr-only">Search findings</span>
            <input
              type="search"
              value={query}
              placeholder="Rule, title or path"
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <CopyButton
            value={() => findingsTableMarkdown(visible)}
            label="Copy"
            title="these findings as Markdown"
            className="copy--quiet"
          />
        </div>
      </div>

      <div className="table-scroll" aria-busy={deferredQuery !== query}>
        <table className="table ledger-table">
          <thead>
            <tr>
              <th scope="col">Severity</th>
              <th scope="col">Rule</th>
              <th scope="col">Location</th>
              <th scope="col">Finding</th>
              <th scope="col">Age</th>
              <th scope="col">Commit</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((finding) => (
              <tr key={`${finding.id}-${finding.path}-${finding.line}`}>
                <td className="ledger-sev">
                  <span className="sev-cell">
                    <SeverityDot severity={finding.severity} />
                    {SEVERITY_LABEL[finding.severity]}
                  </span>
                </td>
                <td className="ledger-rule">
                  <span className="with-copy">
                    <code className="rule-id">{finding.rule}</code>
                    <CopyButton value={finding.rule} iconOnly title="Rule id" />
                  </span>
                </td>
                <td className="loc ledger-loc">
                  <span className="with-copy">
                    <a href={finding.fileUrl} target="_blank" rel="noreferrer" title={`${finding.path}:${finding.line}`}>
                      {finding.path}
                      <span className="loc-line">:{finding.line}</span>
                    </a>
                    <CopyButton value={`${finding.path}:${finding.line}`} iconOnly title="File and line" />
                  </span>
                </td>
                <td className="finding-cell ledger-find">{finding.title}</td>
                <td className="nowrap ledger-age" title={new Date(finding.firstSeen).toISOString()}>
                  {relativeTime(finding.firstSeen)}
                </td>
                <td className="ledger-commit">
                  <a className="mono sha" href={finding.commitUrl} target="_blank" rel="noreferrer">
                    {shortSha(finding.commitSha)}
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {visible.length === 0 ? <p className="muted ledger-empty">No finding matches that filter.</p> : null}
      {visible.length > ROW_LIMIT ? (
        <p className="muted ledger-empty">
          Showing {ROW_LIMIT} of {visible.length} matches. Narrow the search to see the rest.
        </p>
      ) : null}
    </div>
  );
}
