import { useState } from "react";
import type { Prescription, Report } from "../model.js";
import type { Severity } from "../catalog.js";
import { relativeTime } from "../format.js";
import { Card, MicroLabel } from "./ui.js";
import { CopyButton } from "./Copy.js";
import { InlineMarkdown } from "./RichText.js";
import { useQueryValue } from "../url-state.js";
import {
  plainCategory,
  plainFixPrompt,
  plainHealthy,
  plainPrompt,
  plainRisk,
  plainScoreWord,
  plainVerdict,
  severityWord,
} from "../plain.js";

const SEVERITY_TONE: Readonly<Record<Severity, "bad" | "warn" | "neutral">> = {
  critical: "bad",
  high: "bad",
  medium: "warn",
  low: "neutral",
  info: "neutral",
};

function fileUrl(fullName: string, file: { path: string; line: number; sha: string }): string {
  return `https://github.com/${fullName}/blob/${file.sha}/${file.path}${file.line ? `#L${file.line}` : ""}`;
}

function PlainFix({
  report,
  item,
  index,
  open,
  onToggle,
}: {
  report: Report;
  item: Prescription;
  index: number;
  /** Whether this fix's "where it is" detail is showing — one at a time, and the one is in the URL. */
  open: boolean;
  onToggle: () => void;
}) {
  const tone = SEVERITY_TONE[item.severity];

  return (
    <article className="plain-fix" data-severity={item.severity} data-glow="">
      <span className="glow" aria-hidden="true" />
      <div className="plain-fix-head">
        <span className="plain-fix-index" aria-hidden="true">
          {String(index + 1).padStart(2, "0")}
        </span>
        <span className={`plain-fix-sev tone-${tone}`}>{severityWord(item.severity)}</span>
        <span className="plain-fix-meta">
          {item.count} {item.count === 1 ? "place" : "places"} · {plainCategory(item.category)}
        </span>
      </div>

      <h3 className="plain-fix-title">{item.ruleTitle}</h3>
      <p className="plain-fix-risk">{plainRisk(item.category)}</p>

      <div className="plain-fix-do">
        <MicroLabel>What to do</MicroLabel>
        <p>
          <InlineMarkdown text={item.fix} />
        </p>
      </div>

      <div className="plain-fix-actions">
        <CopyButton value={() => plainFixPrompt(report, item)} label="Copy the prompt for this fix" />
        <button type="button" className="link" aria-expanded={open} onClick={onToggle}>
          {open ? "Hide the technical detail" : "Show me where"}
        </button>
      </div>

      {open ? (
        <div className="plain-fix-where">
          <MicroLabel>Where it is</MicroLabel>
          <ul>
            {item.files.slice(0, 6).map((file) => (
              <li key={`${file.path}:${file.line}`}>
                <a className="mono" href={fileUrl(report.fullName, file)} target="_blank" rel="noreferrer">
                  {file.path}
                  {file.line ? `:${file.line}` : ""}
                </a>
              </li>
            ))}
          </ul>
          {item.count > 6 ? <p className="muted small">and {item.count - 6} more in the findings table</p> : null}
          <p className="muted small">
            Rule <code className="rule-id">{item.rule}</code> ·{" "}
            <a href={item.docsUrl} target="_blank" rel="noreferrer">
              what this rule checks <span aria-hidden="true">↗</span>
            </a>
          </p>
        </div>
      ) : null}
    </article>
  );
}

/**
 * The report for whoever shipped the app, not for whoever wrote it. Same scan, said as consequences:
 * what is wrong, what it means for the people using the thing, and one click to hand the fix to the
 * model that wrote it.
 */
export function PlainReport({
  report,
  url,
  onClinical,
}: {
  report: Report;
  url: string;
  /** Take the reader to the other reading of the same scan. Omitted where there is nowhere to go. */
  onClinical?: () => void;
}) {
  const [showPrompt, setShowPrompt] = useState(false);
  /* One fix's detail is open at a time, and which one is in the URL: `?fix=GIT-001` is a link to
     the file and line of that fix, not to the top of the page. */
  const [fix, setFix] = useQueryValue("fix", "");
  const verdict = plainVerdict(report);
  const serious = report.counts.critical + report.counts.high;
  const moderate = report.counts.medium;
  const minor = report.counts.low + report.counts.info;
  const healthy = plainHealthy(report);

  const scale = [
    { word: "Serious", note: "fix before you ship", count: serious, tone: "bad" as const },
    { word: "Moderate", note: "worth this week", count: moderate, tone: "warn" as const },
    { word: "Minor", note: "tidy when you can", count: minor, tone: "neutral" as const },
  ];

  return (
    <div className="plain">
      <section className="plain-verdict" data-tone={verdict.tone} data-glow="">
        <span className="glow" aria-hidden="true" />
        <div className="plain-verdict-main">
          <p className="plain-kicker">
            Plain reading · score {report.score}/100, {plainScoreWord(report.score)}
            {report.scan
              ? ` · read from the ${report.scanIsFull ? "full scan" : "newest review"} ${relativeTime(report.scan.createdAt)}`
              : ""}
          </p>
          <h2 className="plain-title">{verdict.title}</h2>
          <p className="plain-line">{verdict.line}</p>
        </div>

        <ul className="plain-scale" aria-label="How much is open, by how much it matters">
          {scale.map((step) => (
            <li key={step.word} className="plain-scale-item" data-tone={step.count === 0 ? "empty" : step.tone}>
              <strong>{step.count}</strong>
              <span className="plain-scale-word">{step.word}</span>
              <span className="plain-scale-note">{step.note}</span>
            </li>
          ))}
        </ul>
      </section>

      {report.prescriptions.length > 0 ? (
        <section className="plain-fixes" aria-labelledby="plain-fixes">
          <header className="plain-fixes-head">
            <h2 id="plain-fixes">Fix these first</h2>
            <p className="muted small">
              In the order they should be done. Each one is a paragraph you can paste into your AI, and the fix it
              writes will be checked by the next scan.
            </p>
          </header>

          {report.prescriptions.map((item, index) => (
            <PlainFix
              key={item.rule}
              report={report}
              item={item}
              index={index}
              open={fix === item.rule}
              onToggle={() => setFix(fix === item.rule ? "" : item.rule)}
            />
          ))}
        </section>
      ) : null}

      {report.stats.reviews > 0 ? (
        <Card className="plain-prompt">
          <h2>Hand the whole list to your AI</h2>
          <p className="muted small">
            {report.prescriptions.length === 0
              ? "One prompt: it says the scan came back clean, asks the assistant to re-read the app for the same problems, and finishes with the command that proves it."
              : `One prompt with all ${report.prescriptions.length} problems in order, in words a model can act on and you can follow. Paste it into whichever assistant writes this project, then scan again.`}
          </p>
          <div className="plain-prompt-actions">
            <CopyButton value={() => plainPrompt(report, { url })} label="Copy the prompt" />
            <button type="button" className="link" aria-expanded={showPrompt} onClick={() => setShowPrompt((v) => !v)}>
              {showPrompt ? "Hide the prompt" : "Read it first"}
            </button>
          </div>
          {showPrompt ? <pre className="plain-prompt-body">{plainPrompt(report, { url })}</pre> : null}
        </Card>
      ) : null}

      {healthy.length > 0 ? (
        <Card className="plain-good">
          <h2>What is already fine</h2>
          <ul>
            {healthy.map((panel) => (
              <li key={panel.label}>
                <span className="plain-good-text">
                  <strong>{panel.label}</strong>
                  {panel.blurb ? <span> — {panel.blurb}</span> : null}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <p className="plain-note">
        repo-doctor reads every change to this repository and reports what a security engineer would stop and look at.
        None of it asks you to read code: the instructions are written for the assistant that wrote it.
      </p>

      {onClinical ? (
        <section className="plain-more">
          <div className="plain-more-text">
            <MicroLabel>More insight</MicroLabel>
            <p>
              This page is the short version. The clinical reading is the same scan with nothing left
              out: the rule behind each finding, the file and line it sits on, the panels, the score
              trend and every scan that produced them.
            </p>
          </div>
          <button type="button" className="button" onClick={onClinical}>
            Switch to clinical
          </button>
        </section>
      ) : null}
    </div>
  );
}
