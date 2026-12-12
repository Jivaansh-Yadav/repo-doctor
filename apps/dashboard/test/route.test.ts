/**
 * The router is the part of the app every link depends on, and it is pure: a path in, a route out.
 *
 * Two properties matter more than the individual cases. A path the router does not own must answer
 * `null` — a client-side router that claims every URL turns a wrong link into a page that pretends
 * to work — and a hash route from before the move to paths must still land on the same page, because
 * those URLs are in issues, terminals and people's history.
 */
import { describe, expect, it } from "vitest";
import {
  legacyPath,
  matchRoute,
  NO_QUERY,
  parseQuery,
  queryString,
  routeHref,
  routePath,
  type Query,
} from "../src/route.js";

describe("matchRoute", () => {
  it("reads the four pages and the root", () => {
    expect(matchRoute("/")).toEqual({ name: "portfolio" });
    expect(matchRoute("/portfolio")).toEqual({ name: "portfolio" });
    expect(matchRoute("/repositories")).toEqual({ name: "directory" });
    expect(matchRoute("/connect")).toEqual({ name: "connect" });
    expect(matchRoute("/cli")).toEqual({ name: "cli" });
  });

  it("reads a report, with its section from the fragment", () => {
    expect(matchRoute("/r/acme/api")).toEqual({ name: "report", fullName: "acme/api", section: null });
    expect(matchRoute("/r/acme/api", "#findings")).toEqual({
      name: "report",
      fullName: "acme/api",
      section: "findings",
    });
  });

  it("decodes a name that was percent-encoded", () => {
    expect(matchRoute("/r/acme/my%20repo")).toEqual({
      name: "report",
      fullName: "acme/my repo",
      section: null,
    });
  });

  it("treats a trailing slash as the same page", () => {
    expect(matchRoute("/connect/")).toEqual({ name: "connect" });
    expect(matchRoute("/r/acme/api/")).toEqual({ name: "report", fullName: "acme/api", section: null });
  });

  it("claims nothing it does not own", () => {
    // A click on one of these belongs to the server; rendering the portfolio instead would make a
    // broken link look like a working one.
    for (const path of ["/pricing", "/r/acme", "/r/acme/api/extra", "/api/public/repos", "/r/%E0%A4%A/x"]) {
      expect(matchRoute(path)).toBeNull();
    }
  });

  it("ignores a fragment on a page that has no sections", () => {
    expect(matchRoute("/repositories", "#anything")).toEqual({ name: "directory" });
  });
});

describe("the query", () => {
  it("reads the reading, the dialog, the ledger filter, the search and the open fix", () => {
    const query = parseQuery("?reading=clinical&add=acme%2Fapi&sev=critical&q=token&fix=GIT-001");
    expect(query).toEqual({
      reading: "clinical",
      add: "acme/api",
      sev: "critical",
      q: "token",
      fix: "GIT-001",
      connect: null,
    });
  });

  it("reads how a sign-in ended, and nothing it does not recognise", () => {
    // The Worker redirects to `/connect?connect=expired`; without this the reader lands somewhere
    // with no sign-in and no reason.
    expect(parseQuery("?connect=expired").connect).toBe("expired");
    expect(parseQuery("?connect=failed").connect).toBe("failed");
    expect(parseQuery("?connect=ok").connect).toBe("ok");
    expect(parseQuery("?connect=maybe").connect).toBeNull();
  });

  it("ignores a value it does not recognise", () => {
    // A hand-edited `?sev=urgent` must not filter the table to nothing and leave the reader stuck.
    expect(parseQuery("?sev=urgent&reading=loud")).toEqual(NO_QUERY);
  });

  it("tells an open dialog with nothing typed from a closed one", () => {
    expect(parseQuery("?add").add).toBe("");
    expect(parseQuery("?add=acme/api").add).toBe("acme/api");
    expect(parseQuery("").add).toBeNull();
  });

  it("writes keys in one order, so two tabs showing the same page agree", () => {
    const query: Query = { reading: "plain", add: "", sev: "high", q: "tan", fix: "AIR-001", connect: null };
    expect(queryString(query)).toBe("?reading=plain&fix=AIR-001&sev=high&q=tan&add=");
    // The string is built from the parsed values, not from the order the object was written in.
    expect(queryString(reordered(query))).toBe(queryString(query));
  });

  it("writes nothing for a page showing its defaults", () => {
    expect(queryString(NO_QUERY)).toBe("");
  });

  it("carries through the round trip", () => {
    const route = { name: "report" as const, fullName: "acme/api", section: "findings" };
    const href = routeHref({ ...route, query: { ...NO_QUERY, reading: "clinical", sev: "high" } });
    expect(href).toBe("/r/acme/api?reading=clinical&sev=high#findings");
    const back = matchRoute("/r/acme/api", "#findings", "?reading=clinical&sev=high");
    expect(back).toEqual({ ...route, query: { ...NO_QUERY, reading: "clinical", sev: "high" } });
  });

  it("writes the sign-in result as a parameter of the page that shows it", () => {
    expect(queryString({ ...NO_QUERY, connect: "failed" })).toBe("?connect=failed");
    expect(routeHref({ name: "connect", query: { ...NO_QUERY, connect: "expired" } })).toBe(
      "/connect?connect=expired",
    );
  });

  it("is not attached when it names nothing", () => {
    expect(matchRoute("/repositories", "", "?unknown=1")).toEqual({ name: "directory" });
    expect(matchRoute("/repositories", "", "")).toEqual({ name: "directory" });
  });
});

/** Same keys, a different insertion order — the string must not depend on it. */
function reordered(query: Query): Query {
  return {
    q: query.q,
    sev: query.sev,
    add: query.add,
    fix: query.fix,
    reading: query.reading,
    connect: query.connect,
  };
}

describe("routePath", () => {
  it("writes the path each route is read at", () => {
    expect(routePath({ name: "portfolio" })).toBe("/");
    expect(routePath({ name: "directory" })).toBe("/repositories");
    expect(routePath({ name: "connect" })).toBe("/connect");
    expect(routePath({ name: "cli" })).toBe("/cli");
    expect(routePath({ name: "report", fullName: "acme/api", section: null })).toBe("/r/acme/api");
  });

  it("survives the round trip, section and all", () => {
    const route = { name: "report" as const, fullName: "acme/api.js", section: "findings" };
    const path = routePath(route);
    expect(path).toBe("/r/acme/api.js");
    const back = matchRoute(path, "#findings");
    expect(back).toEqual(route);
  });
});

describe("legacyPath", () => {
  it("turns a hash route into the path it became", () => {
    expect(legacyPath("https://rd.test/#/r/acme/api")).toBe("/r/acme/api");
    expect(legacyPath("https://rd.test/#/repositories")).toBe("/repositories");
    expect(legacyPath("https://rd.test/#/")).toBe("/");
  });

  it("keeps a section behind the first fragment", () => {
    // The old form doubled the `#`: `#/r/acme/api#findings` is a route and a section.
    expect(legacyPath("https://rd.test/#/r/acme/api#findings")).toBe("/r/acme/api#findings");
  });

  it("leaves the query where a query belongs", () => {
    // `next` is echoed back with `?connect=ok`; a query after a hash is not a query.
    expect(legacyPath("https://rd.test/?connect=ok#/connect")).toBe("/connect?connect=ok");
  });

  it("says nothing about a URL that is already a path", () => {
    expect(legacyPath("https://rd.test/r/acme/api")).toBeNull();
    expect(legacyPath("https://rd.test/")).toBeNull();
  });
});
