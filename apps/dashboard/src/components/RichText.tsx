/**
 * Rule text is authored in Markdown — the same strings the docs page renders — so a fix instruction
 * that says "add `with (security_invoker = true)`" reaches the dashboard with the backticks still in
 * it. Printing them is a small bug the reader pays for every time: the sentence reads as source.
 *
 * This renders the two inline forms those strings actually use — a code span and a strong run — and
 * nothing else. It is not a Markdown parser: a heading or a list inside a rule's `fix` would still
 * come out as text, because that is a ruleset problem and a half-parser would hide it.
 *
 * A code span is a copy target. It is the exact string someone needs in an editor, and it is usually
 * the reason they opened the report.
 */

import { useEffect, useRef, useState } from "react";
import { copyText } from "./Copy.js";

const TOKEN = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)\s]+\))/g;
const LINK = /^\[([^\]]+)\]\(([^)\s]+)\)$/;

function CodeSpan({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  return (
    <button
      type="button"
      className={`inline-mark${copied ? " is-copied" : ""}`}
      title={`Copy ${value}`}
      aria-label={`Copy ${value}`}
      onClick={async () => {
        const ok = await copyText(value);
        if (!ok) return;
        window.clearTimeout(timer.current);
        setCopied(true);
        timer.current = window.setTimeout(() => setCopied(false), 1200);
      }}
    >
      {value}
    </button>
  );
}

export function InlineMarkdown({ text }: { text: string }) {
  return (
    <>
      {text.split(TOKEN).map((part, index) => {
        if (part.length > 2 && part.startsWith("`") && part.endsWith("`")) {
          return <CodeSpan key={index} value={part.slice(1, -1)} />;
        }
        if (part.length > 4 && part.startsWith("**") && part.endsWith("**")) {
          return <strong key={index}>{part.slice(2, -2)}</strong>;
        }
        const link = LINK.exec(part);
        if (link !== null) {
          return (
            <a key={index} href={link[2]} target="_blank" rel="noreferrer">
              {link[1]}
            </a>
          );
        }
        return part;
      })}
    </>
  );
}
