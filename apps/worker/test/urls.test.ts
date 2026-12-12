/**
 * One address for a repository's report, used by every surface that links to it.
 *
 * The tests are about the two decisions the function makes: which origin wins, and what it answers
 * when the deployment names no origin at all. Both are easy to get wrong in a way that publishes a
 * link nobody can open.
 */
import { describe, expect, it } from "vitest";
import { reportUrlFor } from "../src/urls.js";
import type { Env } from "../src/env.js";

const env = (over: Partial<Env> = {}) => over as Env;

describe("reportUrlFor", () => {
  it("builds the path the dashboard routes", () => {
    expect(reportUrlFor(env({ DASHBOARD_ORIGIN: "https://rd.test" }), "acme", "api")).toBe(
      "https://rd.test/r/acme/api",
    );
  });

  it("prefers the address people are meant to see", () => {
    // A deployment behind a custom domain still has a workers.dev origin; a link is only useful if it
    // uses the name the reader knows.
    expect(
      reportUrlFor(
        env({ PUBLIC_ORIGIN: "https://doctor.acme.dev", DASHBOARD_ORIGIN: "https://rd.workers.dev" }),
        "acme",
        "api",
      ),
    ).toBe("https://doctor.acme.dev/r/acme/api");
  });

  it("does not double a trailing slash in the configured origin", () => {
    expect(reportUrlFor(env({ PUBLIC_ORIGIN: "https://rd.test/" }), "acme", "api")).toBe(
      "https://rd.test/r/acme/api",
    );
  });

  it("encodes a name so the path stays one path", () => {
    expect(reportUrlFor(env({ PUBLIC_ORIGIN: "https://rd.test" }), "ac me", "a/b")).toBe(
      "https://rd.test/r/ac%20me/a%2Fb",
    );
  });

  it("answers nothing when the deployment names no origin", () => {
    // Better no link than `undefined/r/acme/api` in a pull-request comment.
    expect(reportUrlFor(env({}), "acme", "api")).toBeUndefined();
  });
});
