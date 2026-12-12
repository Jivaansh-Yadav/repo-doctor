/**
 * Where the dashboard lives in the address bar.
 *
 * These are real paths — `/portfolio`, `/r/owner/name`, `/connect` — not hash routes. The hash came
 * first because a static file host answers an unknown path with a 404 and the fragment was the only
 * thing the browser could change without asking a server. That reason expired: the Worker already
 * forwards every non-API `GET` to the asset handler, and `not_found_handling` is
 * `single-page-application`, so `/r/acme/api` returns the dashboard and the JS reads it.
 *
 * What the change buys, in the order it was noticed:
 *
 * - a link pastes into an issue, a chat or a README as `https://…/r/acme/api`. A `#` in the middle of
 *   a URL is the character some clients strip, some escape, and every analytics tool drops: the
 *   fragment never reaches a server, so it is invisible to logs and to any referrer.
 * - the section of a report is a fragment again — `/r/acme/api#findings` — which is what the browser
 *   has always known how to scroll. The old form put the section behind the first `#` and the route
 *   behind the second, and needed the router to split them by hand.
 * - the OAuth callback appends `?connect=ok`, and a query after a hash is not a query. `next` is
 *   `/connect` now, so the flag lands where `installedJustNow()` reads it.
 *
 * Two rules keep that honest:
 *
 * - a legacy `#/r/acme/api` is still a link someone saved, so it is rewritten to `/r/acme/api` on
 *   arrival (`legacyPath`) rather than rendering an empty portfolio.
 * - `matchRoute` answers `null` for a path this router does not own, so a click on an unknown path is
 *   left to the server instead of being swallowed into the portfolio.
 */

import { SEVERITIES } from "./model.js";
import type { Severity } from "./api.js";

export type Route = (
  | { name: "portfolio" }
  | { name: "directory" }
  | { name: "connect" }
  | { name: "cli" }
  /** `section` is the part of the report to land on: `/r/owner/name#findings`. */
  | { name: "report"; fullName: string; section: string | null }
) & { query?: Query };

/**
 * What a page is showing, kept in the query string.
 *
 * The address bar already carries the route and the section; everything that decides *what* of the
 * page a reader is looking at belongs next to it, for the same reason: a filtered findings table, a
 * clinical reading, an open `Add a repository` box are all things one person wants to send to
 * another. Each is optional, and only written when it differs from the default, so an untouched
 * page has the short URL it always had.
 */
export type Reading = "plain" | "clinical";

/**
 * How a GitHub sign-in ended, when the Worker sent the browser back.
 *
 * `expired` and `failed` used to be dead ends: the callback redirected to `?connect=expired` and no
 * page read it, so the reader landed on the portfolio with no sign-in and no explanation. The flag
 * is carried on the route now, shown once, and then removed from the address bar — a message about
 * something that happened is not part of what a shared link should say.
 */
export type ConnectOutcome = "ok" | "expired" | "failed";

export type Query = {
  /** Which reading of the report: `plain` for the consequences, `clinical` for every rule and line. */
  reading: Reading | null;
  /** The `Add a repository` dialog. `null` is closed; a string is open, and prefilled with it. */
  add: string | null;
  /** The findings ledger's severity filter. `all` is a filter someone chose, `null` is no filter. */
  sev: Severity | "all" | null;
  /** The findings ledger's search box. */
  q: string | null;
  /** The prescription whose "where it is" detail is open, by rule id. */
  fix: string | null;
  /** How the last sign-in ended. Shown once, then dropped. */
  connect: ConnectOutcome | null;
};

export const NO_QUERY: Query = { reading: null, add: null, sev: null, q: null, fix: null, connect: null };

/** The query a location names, ignoring anything it does not recognise. */
export function parseQuery(search: string): Query {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const reading = params.get("reading");
  const sev = params.get("sev");
  const q = params.get("q");
  const connect = params.get("connect");
  return {
    reading: reading === "plain" || reading === "clinical" ? reading : null,
    add: params.has("add") ? (params.get("add") ?? "") : null,
    sev:
      sev === "all" || (sev !== null && (SEVERITIES as readonly string[]).includes(sev))
        ? (sev as Query["sev"])
        : null,
    q: q === null || q === "" ? null : q,
    fix: params.get("fix") || null,
    connect: connect === "ok" || connect === "expired" || connect === "failed" ? connect : null,
  };
}

/** The parameters this module owns. Anything else in the URL belongs to someone else. */
const KNOWN_KEYS = new Set(["reading", "fix", "sev", "q", "add", "connect"]);

/**
 * The query as a string, in a fixed key order.
 *
 * The order is not cosmetic: two URLs that show the same page should be the same string, or a
 * reader comparing two tabs sees a difference that is not there. Empty values are dropped, so the
 * default page has no `?` at all.
 *
 * `keep` is the query the document already had. Parameters this module does not own — `?connect=ok`
 * from an OAuth callback, `?perf=low` — are carried through at the end rather than dropped: rewriting
 * the address bar is not licence to forget what someone else put in it.
 */
export function queryString(query: Query, keep?: URLSearchParams): string {
  const params = new URLSearchParams();
  if (query.reading !== null) params.set("reading", query.reading);
  if (query.fix !== null) params.set("fix", query.fix);
  if (query.sev !== null) params.set("sev", query.sev);
  if (query.q !== null) params.set("q", query.q);
  if (query.add !== null) params.set("add", query.add);
  if (query.connect !== null) params.set("connect", query.connect);
  for (const [key, value] of keep ?? []) {
    if (!KNOWN_KEYS.has(key)) params.append(key, value);
  }
  const search = params.toString();
  return search === "" ? "" : `?${search}`;
}

/**
 * Change the query in the address bar without a render and without a history entry.
 *
 * Called by the panels that own one piece of state — the reading, the ledger filter, an open fix —
 * for the same reason `pushState` is not used: a search box typed into is not a page someone wants
 * to press Back through. The keys the caller does not name are read from the live URL first, so two
 * panels writing at once cannot erase each other.
 */
export function replaceQuery(patch: Partial<Query>): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  const query = { ...parseQuery(url.search), ...patch };
  const search = queryString(query, url.searchParams);
  window.history.replaceState(null, "", `${url.pathname}${search}${url.hash}`);
}

/** The path a route is read at. A report's section is a fragment, so it is not part of this. */
export function routePath(route: Route): string {
  switch (route.name) {
    case "directory":
      return "/repositories";
    case "connect":
      return "/connect";
    case "cli":
      return "/cli";
    case "report":
      return `/r/${route.fullName
        .split("/")
        .map((part) => encodeURIComponent(part))
        .join("/")}`;
    default:
      return "/";
  }
}

/**
 * The address a route is shown at: the path, the query, and the report's section as a fragment.
 *
 * This is what a click on a rail link and a `pushState` both use, so the address bar never shows a
 * URL the page would not reload to. The section is not part of `routePath` because a share link and
 * the chart index append it themselves.
 */
export function routeHref(route: Route): string {
  const fragment = route.name === "report" && route.section ? `#${route.section}` : "";
  return `${routePath(route)}${queryString(route.query ?? NO_QUERY)}${fragment}`;
}

function sectionOf(hash: string): string | null {
  const raw = hash.replace(/^#/, "");
  return raw === "" ? null : raw;
}

/**
 * The route a path names, or `null` when the path is not one of ours.
 *
 * `hash` is the fragment the caller arrived with. A report takes it as its section; every other route
 * ignores it, because `/repositories#anything` is still the directory. `search` is the query — the
 * dialogs, filters and reading it names are read by the panels that own them, so it is parsed here
 * once and carried on the route instead of being read from `window` in four places.
 *
 * A query that names nothing (`?x=1`, or the empty string) is not attached at all, so a clean page
 * is the same object it was before the query existed and `routeHref` writes no `?`.
 */
export function matchRoute(pathname: string, hash = "", search = ""): Route | null {
  // Trailing slashes are the same page: `/connect/` is what a hand-typed URL looks like.
  const clean = pathname.replace(/\/+$/, "");
  const query = parseQuery(search);
  const extra: { query?: Query } = queryString(query) === "" ? {} : { query };
  if (clean === "" || clean === "/portfolio") return { name: "portfolio", ...extra };
  if (clean === "/repositories") return { name: "directory", ...extra };
  if (clean === "/connect") return { name: "connect", ...extra };
  if (clean === "/cli") return { name: "cli", ...extra };

  const match = /^\/r\/([^/]+)\/([^/]+)$/.exec(clean);
  if (match?.[1] === undefined || match[2] === undefined) return null;
  try {
    return {
      name: "report",
      fullName: `${decodeURIComponent(match[1])}/${decodeURIComponent(match[2])}`,
      section: sectionOf(hash),
      ...extra,
    };
  } catch {
    // `%E0%A4%A` is not a name; a malformed escape must not throw inside a render.
    return null;
  }
}

/**
 * The path to show for a location that still carries a hash route.
 *
 * `#/r/acme/api#findings` becomes `/r/acme/api#findings`, and the query is kept in front of it
 * because it belongs to the document, not to the route. Returns `null` when there is nothing to
 * migrate, which is every visit that was already a path.
 */
export function legacyPath(url: string): string | null {
  const at = url.indexOf("#/");
  if (at < 0) return null;
  const hash = url.slice(at + 1);
  const cut = hash.indexOf("#", 1);
  const route = cut < 0 ? hash.slice(1) : hash.slice(1, cut);
  const fragment = cut < 0 ? "" : hash.slice(cut);
  const search = new URL(url, "http://localhost").search;
  const path = `/${route}`.replace(/^\/\/+/, "/");
  return `${path}${search}${fragment}`;
}
