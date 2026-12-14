/**
 * Clipboard affordances.
 *
 * The dashboard's output is text someone pastes somewhere else — a pull request comment, an issue, a
 * ticket, an agent's prompt. A page that only lets you *look* at that text makes the reader
 * transcribe it by hand, which is where the first typo comes from. So every piece of text that has a
 * life outside this page gets a copy control, and the controls share one behaviour:
 *
 *  - the click is the only thing that computes the payload (`value` may be a function),
 *  - a failed copy says so instead of silently doing nothing,
 *  - and the result is announced, because a button that changes colour is not a result for a screen
 *    reader.
 */

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

type CopyState = "idle" | "copied" | "failed";

/**
 * The clipboard API needs a secure context and a permission that a preview iframe may not grant, so
 * there is a fallback: a throwaway textarea and the pre-HTML5 command. Deprecated, still the only
 * thing that works when `navigator.clipboard` is missing.
 */
function legacyCopy(value: string): boolean {
  const area = document.createElement("textarea");
  area.value = value;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "-1000px";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  }
  area.remove();
  return copied;
}

/** Copy text, and say whether it worked rather than throwing into a click handler. */
export async function copyText(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard !== undefined && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Fall through: a refused permission is what the fallback is for.
  }
  return legacyCopy(value);
}

function CopyGlyph({ state }: { state: CopyState }) {
  if (state === "copied") {
    return (
      <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
      </svg>
    );
  }
  if (state === "failed") {
    return (
      <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <path d="M5 5l6 6M11 5l-6 6" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <rect x="5.75" y="5.75" width="7.5" height="7.5" rx="1.75" />
      <path d="M10.25 3.5a1.75 1.75 0 0 0-1.75-1.25H4A2.25 2.25 0 0 0 1.75 4.5v4.5A1.75 1.75 0 0 0 3 10.75" />
    </svg>
  );
}

/**
 * One copy target.
 *
 * `iconOnly` is for text that already sits in a row — a rule id, a commit sha, a path — where a
 * labelled button would be wider than the value. Those stay invisible until the row is hovered or
 * the control is focused, so a table of findings does not turn into a wall of buttons; they are
 * still in the tab order, which is what makes them usable without a mouse.
 */
export function CopyButton({
  value,
  label = "Copy",
  iconOnly = false,
  title,
  className = "",
}: {
  value: string | (() => string);
  label?: string;
  iconOnly?: boolean;
  /** What is being copied, for the tooltip and the screen reader: "Copy path". */
  title?: string;
  className?: string;
}) {
  const [state, setState] = useState<CopyState>("idle");
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function run() {
    window.clearTimeout(timer.current);
    const payload = typeof value === "function" ? value() : value;
    const copied = await copyText(payload);
    setState(copied ? "copied" : "failed");
    timer.current = window.setTimeout(() => setState("idle"), copied ? 1500 : 2400);
  }

  const name = title ?? label;

  return (
    <button
      type="button"
      className={
        `copy${iconOnly ? " copy--icon" : ""}` +
        `${state === "copied" ? " is-copied" : ""}${state === "failed" ? " is-failed" : ""}` +
        (className === "" ? "" : ` ${className}`)
      }
      onClick={() => void run()}
      title={`Copy ${name.toLowerCase()}`}
      aria-label={iconOnly ? `Copy ${name.toLowerCase()}` : undefined}
    >
      <CopyGlyph state={state} />
      {iconOnly ? null : (
        <span className="copy-label">{state === "copied" ? "Copied" : state === "failed" ? "Failed" : label}</span>
      )}
      <span className="sr-only" role="status">
        {state === "copied" ? "Copied to clipboard" : state === "failed" ? "Could not copy" : ""}
      </span>
    </button>
  );
}

export interface CopyMenuItem {
  id: string;
  label: string;
  /** The right-aligned tag: what format the item produces. */
  hint?: string;
  value?: string | (() => string);
  /** Optional direct action (e.g. file download) instead of clipboard copy. */
  action?: () => void;
}

/**
 * Where a menu hangs off its trigger.
 *
 * `end` is right-aligned to the trigger, which is the shape you want when the trigger is the last
 * thing in a row. But that assumption belongs to the layout above the component, and the layout
 * breaks it: once the header's actions wrap onto their own line, the trigger can sit near the left
 * of the window, and a 248px menu hanging leftwards from it runs off the screen — the first
 * characters of every item clipped, "Portfolio as Markdown" reading "ortfolio as Markdown".
 *
 * So the placement is measured instead of assumed: hang left while there is room, otherwise hang
 * right, and if the window is too narrow for either, pin the menu to the gutter and let it be the
 * widest thing that fits.
 */
export type CopyMenuPlacement = { align: "end" } | { align: "start" } | { align: "clamped"; left: number };

export const MENU_GUTTER = 8;

export function placeMenu(
  trigger: { left: number; right: number },
  menuWidth: number,
  viewportWidth: number,
  gutter = MENU_GUTTER,
): CopyMenuPlacement {
  if (trigger.right - gutter - menuWidth >= 0) return { align: "end" };
  if (trigger.left + gutter + menuWidth <= viewportWidth) return { align: "start" };
  return { align: "clamped", left: gutter - trigger.left };
}

/**
 * A menu, not a button with a hidden second button: a report has four different texts worth copying
 * and they are different enough to name. The trigger reports the result after the menu closes, so the
 * feedback lands where the click was.
 */
export function CopyMenu({
  items,
  label = "Copy",
  className = "",
}: {
  items: CopyMenuItem[];
  label?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<CopyState>("idle");
  const [placement, setPlacement] = useState<CopyMenuPlacement>({ align: "end" });
  const wrap = useRef<HTMLDivElement | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const menu = useRef<HTMLDivElement | null>(null);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  /* Measured before paint, so the menu never appears in the wrong place and then jumps. A resize
     while it is open re-measures for the same reason: the wrap that stranded it can unhappen. */
  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const box = trigger.current?.getBoundingClientRect();
      const width = menu.current?.offsetWidth ?? 0;
      if (box === undefined || width === 0) return;
      setPlacement(placeMenu(box, width, window.innerWidth));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (wrap.current !== null && !wrap.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    // The first item takes focus, so the menu is usable from the keyboard the moment it opens.
    menu.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);

  function onMenuKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const entries = [...(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
    if (entries.length === 0) return;
    const at = entries.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "ArrowDown" ? at + 1 : at - 1;
    entries[(next + entries.length) % entries.length]?.focus();
  }

  async function choose(item: CopyMenuItem) {
    window.clearTimeout(timer.current);
    if (item.action !== undefined) {
      item.action();
      setState("copied");
      setOpen(false);
      trigger.current?.focus();
      timer.current = window.setTimeout(() => setState("idle"), 1600);
      return;
    }
    const payload = typeof item.value === "function" ? item.value() : (item.value ?? "");
    const copied = await copyText(payload);
    setState(copied ? "copied" : "failed");
    setOpen(false);
    trigger.current?.focus();
    timer.current = window.setTimeout(() => setState("idle"), copied ? 1600 : 2400);
  }

  const text = state === "copied" ? "Copied" : state === "failed" ? "Failed" : label;

  return (
    <div className={`copy-wrap${className === "" ? "" : ` ${className}`}`} ref={wrap}>
      <button
        type="button"
        ref={trigger}
        className={`button button--ghost button--small copy-trigger${state === "copied" ? " is-copied" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <CopyGlyph state={state} />
        <span className="copy-label">{text}</span>
        <svg className="copy-chevron" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <path d="m4.5 6.5 3.5 3.5 3.5-3.5" />
        </svg>
        <span className="sr-only" role="status">
          {state === "copied" ? "Copied to clipboard" : state === "failed" ? "Could not copy" : ""}
        </span>
      </button>

      {open ? (
        <div
          className={`copy-menu copy-menu--${placement.align}`}
          role="menu"
          aria-label={label}
          ref={menu}
          onKeyDown={onMenuKey}
          style={placement.align === "clamped" ? { left: placement.left } : undefined}
        >
          {items.map((item) => (
            <button key={item.id} type="button" role="menuitem" onClick={() => void choose(item)}>
              <span className="copy-menu-label">{item.label}</span>
              {item.hint === undefined ? null : <span className="copy-menu-hint">{item.hint}</span>}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * A command or a config block with its copy control attached. The label is not decoration: two
 * snippets on one screen are two different things to paste, and unlabelled blocks get mixed up.
 */
export function Snippet({
  label,
  value,
  className = "",
}: {
  label: string;
  value: string;
  className?: string;
}) {
  return (
    <figure className={`snippet${className === "" ? "" : ` ${className}`}`}>
      <figcaption className="snippet-head">
        <span className="micro">{label}</span>
        <CopyButton value={value} label="Copy" className="copy--quiet" title={label} />
      </figcaption>
      <pre className="snippet-body">
        <code>{value}</code>
      </pre>
    </figure>
  );
}
