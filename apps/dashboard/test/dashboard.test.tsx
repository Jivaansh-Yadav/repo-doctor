/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../src/App.js";
import { CHART_SLOTS } from "../src/chart.js";
import { ACTIVE_CATEGORIES } from "../src/catalog.js";

function jsonResponse(body: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => body } as Response;
}

function latest(over: Record<string, unknown> = {}) {
  return {
    pullNumber: null,
    headSha: "head01",
    commitSha: "abcdef1234",
    pass: "scheduled",
    score: 62,
    conclusion: "failure",
    counts: { critical: 1, high: 0, medium: 0, low: 0, info: 0 },
    findings: 1,
    createdAt: new Date().toISOString(),
    ...over,
  };
}

function reportBody() {
  return {
    repository: { owner: "acme", name: "api", fullName: "acme/api", isPrivate: false },
    reviews: [
      {
        ...latest(),
        ref: "refs/heads/main",
        agentAuthored: false,
        findings: [
          { id: "fp1", rule: "SEC-002", severity: "critical", path: "src/keys.ts", line: 9, title: "Private key in the repository" },
        ],
      },
    ],
    generatedAt: new Date().toISOString(),
  };
}

/**
 * The report opens on the plain reading. Tests about rules, panels and workflows are about the other
 * one, so they ask for it the way a reader would: by remembering the choice.
 */
function clinicalView() {
  localStorage.setItem("repo-doctor-report-view", "clinical");
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
  localStorage.clear();
  sessionStorage.clear();
});

/**
 * Stand at a path before rendering.
 *
 * The app reads the address bar once, the way a browser hands a URL to a page, so a test arrives by
 * writing the location rather than by clicking its way there. `replaceState` is what a hand-typed
 * URL does: no history entry, and no navigation the test has to wait for.
 */
function visit(path: string) {
  window.history.replaceState(null, "", path);
}

beforeEach(() => {
  // Every test starts at the portfolio and without a query string: `?connect=ok` is a state one test
  // needs and no other.
  window.history.replaceState(null, "", "/");
});

describe("dashboard", () => {
  it("shows the empty state when no repository is tracked", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ repositories: [] })));
    render(<App />);
    expect(await screen.findByText("No repositories yet")).toBeTruthy();
  });

  it("falls back to the sample estate when the API is unreachable", async () => {
    clinicalView();
    visit("/r/northwind/payments-api");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("connection refused");
      }),
    );
    render(<App />);
    expect((await screen.findAllByText(/Sample data/)).length).toBeGreaterThan(0);
    expect(await screen.findByText("northwind/payments-api", { selector: "h1" })).toBeTruthy();
    expect(screen.getByLabelText(/Health score \d+ out of 100/)).toBeTruthy();
    expect(screen.getAllByText("Test panels").length).toBeGreaterThan(0);
  });

  it("renders the report from the live API", async () => {
    clinicalView();
    visit("/r/acme/api");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).includes("/report")
          ? jsonResponse(reportBody())
          : jsonResponse({
              repositories: [
                { owner: "acme", name: "api", fullName: "acme/api", isPrivate: false, latest: latest(), latestScan: latest() },
              ],
            }),
      ),
    );

    render(<App />);
    expect(await screen.findByText("acme/api", { selector: "h1" })).toBeTruthy();
    expect(screen.getByLabelText("Health score 62 out of 100")).toBeTruthy();
    expect(screen.getAllByText("SEC-002").length).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { name: "Secrets" })).toBeTruthy();

    const hrefs = screen.getAllByRole("link").map((node) => node.getAttribute("href"));
    expect(hrefs).toContain("https://github.com/acme/api/blob/abcdef1234/src/keys.ts#L9");
  });

  it("labels the trend axis once per date, however short the series", async () => {
    clinicalView();
    // One review is one point: first, middle and last are the same review.
    visit("/r/acme/api");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).includes("/report") ? jsonResponse(reportBody()) : jsonResponse({ repositories: [] }),
      ),
    );

    render(<App />);
    await screen.findByText("acme/api", { selector: "h1" });
    const trend = document.querySelector("[aria-label^='Score trend']");
    expect(trend?.querySelectorAll("text.tick")).toHaveLength(1);
  });

  it("exports the analysis as a PDF", async () => {
    visit("/r/acme/api");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).includes("/report") ? jsonResponse(reportBody()) : jsonResponse({ repositories: [] }),
      ),
    );

    const createObjectURL = vi.fn(() => "blob:report");
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { value: createObjectURL, configurable: true, writable: true });
    Object.defineProperty(URL, "revokeObjectURL", { value: revokeObjectURL, configurable: true, writable: true });
    const clicked: HTMLAnchorElement[] = [];
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        clicked.push(this);
      });

    render(<App />);
    await screen.findByText("acme/api", { selector: "h1" });
    fireEvent.click(screen.getByRole("button", { name: "Export PDF" }));

    await waitFor(() => expect(clicked).toHaveLength(1));
    expect(clicked[0]!.download).toMatch(/^repo-doctor-acme-api-\d{4}-\d{2}-\d{2}\.pdf$/);
    expect(clicked[0]!.href).toBe("blob:report");
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("button", { name: "Export PDF" })).toBeTruthy();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:report");
    click.mockRestore();
  });

  it("summarises the estate on the portfolio page", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("/report")) return jsonResponse(reportBody());
        return jsonResponse({
          repositories: [
            { owner: "acme", name: "api", fullName: "acme/api", isPrivate: false, latest: latest(), latestScan: latest() },
            {
              owner: "acme",
              name: "docs",
              fullName: "acme/docs",
              isPrivate: false,
              latest: latest({ score: 97, counts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 }, findings: 0 }),
              latestScan: latest({ score: 97, counts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 }, findings: 0 }),
            },
          ],
        });
      }),
    );

    render(<App />);
    expect(await screen.findByRole("heading", { name: "Portfolio" })).toBeTruthy();
    const register = await screen.findByRole("table");
    expect(within(register).getByText("api", { exact: false })).toBeTruthy();
    expect(screen.getByText("2", { selector: ".kpi strong" })).toBeTruthy();
    expect(screen.getByText(/2 repositories, 1 healthy/)).toBeTruthy();
  });

  it("excludes public repositories from Recently scanned while keeping them searchable", async () => {
    const scanned = (score: number, hoursAgo: number) =>
      latest({ score, createdAt: new Date(Date.now() - hoursAgo * 3_600_000).toISOString() });

    const repositories = [
      {
        owner: "acme",
        name: "public-lib",
        fullName: "acme/public-lib",
        isPrivate: false,
        latest: scanned(95, 1),
        latestScan: scanned(95, 1),
      },
      {
        owner: "acme",
        name: "private-core",
        fullName: "acme/private-core",
        isPrivate: true,
        latest: scanned(88, 2),
        latestScan: scanned(88, 2),
      },
    ];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("/report")) return jsonResponse(reportBody());
        if (String(url).includes("/api/public/repos/search")) {
          return jsonResponse({ query: "public", repositories: [repositories[0]] });
        }
        return jsonResponse({ repositories });
      }),
    );

    render(<App />);
    await screen.findByRole("heading", { name: "Portfolio" });
    await waitFor(() => expect(document.querySelectorAll(".rail-repos li")).toHaveLength(1));
    expect(railNames().join(" ")).toContain("private-core");
    expect(railNames().join(" ")).not.toContain("public-lib");

    const searchInput = screen.getByRole("combobox", { name: "Search repository analytics" });
    fireEvent.focus(searchInput);
    fireEvent.change(searchInput, { target: { value: "public-lib" } });
    const listbox = await screen.findByRole("listbox", { name: "Matching repositories" });
    const option = within(listbox).getByRole("option");
    expect(option.textContent).toContain("acme/public-lib");
  });

  it("keeps the rail to the private repositories scanned most recently", async () => {
    // The rail is a shortcut for owned private repos, showing the latest six scans newest first.
    const scanned = (score: number, hoursAgo: number) =>
      latest({ score, createdAt: new Date(Date.now() - hoursAgo * 3_600_000).toISOString() });

    const repositories = [
      { owner: "acme", name: "never", fullName: "acme/never", isPrivate: true, latest: null, latestScan: null },
      ...Array.from({ length: 8 }, (_, index) => ({
        owner: "acme",
        name: `r${index}`,
        fullName: `acme/r${index}`,
        isPrivate: true,
        latest: scanned(90 - index, index + 1),
        latestScan: scanned(90 - index, index + 1),
      })),
    ];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("/report")) return jsonResponse(reportBody());
        return jsonResponse({ repositories });
      }),
    );

    render(<App />);
    await screen.findByRole("heading", { name: "Portfolio" });
    await waitFor(() => expect(document.querySelectorAll(".rail-repos li")).toHaveLength(6));

    const names = [...document.querySelectorAll(".rail-name")].map((node) => node.textContent ?? "");
    expect(names[0]).toContain("r0");
    expect(names.join(" ")).not.toContain("never");
    expect(names.join(" ")).not.toContain("r7");
    expect(screen.getByText("Recently scanned")).toBeTruthy();
  });

  /**
   * The pinned set is what lets the rail answer "where is the repository I am working on". These
   * tests pin from both entry points, because a repository that is not already in the rail's six
   * rows has no rail pin to click.
   */
  function estate(count: number) {
    const scanned = (score: number, hoursAgo: number) =>
      latest({ score, createdAt: new Date(Date.now() - hoursAgo * 3_600_000).toISOString() });
    return Array.from({ length: count }, (_, index) => ({
      owner: "acme",
      name: "r" + index,
      fullName: "acme/r" + index,
      isPrivate: true,
      latest: scanned(90 - index, index + 1),
      latestScan: scanned(90 - index, index + 1),
    }));
  }

  function railNames() {
    return [...document.querySelectorAll(".rail-name")].map((node) => node.textContent ?? "");
  }

  it("holds a pinned repository above the rail's recency order", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("/report")) return jsonResponse(reportBody());
        return jsonResponse({ repositories: estate(8) });
      }),
    );

    render(<App />);
    await waitFor(() => expect(document.querySelectorAll(".rail-repos li")).toHaveLength(6));
    expect(railNames()[0]).toContain("r0");

    fireEvent.click(screen.getByRole("button", { name: "Pin acme/r3" }));

    await waitFor(() => expect(railNames()[0]).toContain("r3"));
    // Pinned, but still newest-first underneath it.
    expect(railNames()[1]).toContain("r0");
    expect(JSON.parse(localStorage.getItem("repo-doctor.pinned") ?? "[]")).toEqual(["acme/r3"]);
    expect(screen.getByRole("button", { name: "Unpin acme/r3" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("unpins back to plain recency", async () => {
    localStorage.setItem("repo-doctor.pinned", JSON.stringify(["acme/r4"]));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("/report")) return jsonResponse(reportBody());
        return jsonResponse({ repositories: estate(8) });
      }),
    );

    render(<App />);
    await waitFor(() => expect(railNames()[0]).toContain("r4"));

    fireEvent.click(screen.getByRole("button", { name: "Unpin acme/r4" }));

    await waitFor(() => expect(railNames()[0]).toContain("r0"));
    expect(JSON.parse(localStorage.getItem("repo-doctor.pinned") ?? "[]")).toEqual([]);
  });

  it("pins a repository from the Repositories page, even one outside the rail", async () => {
    // r7 is the seventh-newest scan, so the rail has no row for it and no pin to click: the
    // directory is the only place it can be pinned from.
    visit("/repositories");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("/report")) return jsonResponse(reportBody());
        return jsonResponse({ repositories: estate(8) });
      }),
    );

    render(<App />);
    const table = await screen.findByRole("table");
    expect(railNames().join(" ")).not.toContain("r7");

    fireEvent.click(within(table).getByRole("button", { name: "Pin acme/r7" }));

    await waitFor(() => expect(railNames()[0]).toContain("r7"));
    expect(JSON.parse(localStorage.getItem("repo-doctor.pinned") ?? "[]")).toEqual(["acme/r7"]);
    // The rail still holds six rows: a pin displaces the oldest scan, it does not extend the list.
    expect(document.querySelectorAll(".rail-repos li")).toHaveLength(6);
  });

  it("drops a repository's pin when the repository is removed", async () => {
    // A pin for a repository that is no longer watched is a promise the rail cannot keep.
    localStorage.setItem("repo-doctor.added", JSON.stringify(["acme/r2"]));
    localStorage.setItem("repo-doctor.pinned", JSON.stringify(["acme/r2"]));
    visit("/repositories");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("/report")) return jsonResponse(reportBody());
        return jsonResponse({ repositories: estate(8) });
      }),
    );

    render(<App />);
    const table = await screen.findByRole("table");

    fireEvent.click(within(table).getByRole("button", { name: "Remove acme/r2" }));

    await waitFor(() => expect(JSON.parse(localStorage.getItem("repo-doctor.pinned") ?? "[]")).toEqual([]));
    expect(JSON.parse(localStorage.getItem("repo-doctor.added") ?? "[]")).toEqual([]);
  });

  it("keeps the tall cards in the main column", async () => {
    // The sidebar sits beside the main column with `align-items: start`, so a short main
    // column leaves a void. Both pages therefore put the tallest card on the left.
    visit("/");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("connection refused");
      }),
    );

    render(<App />);
    await screen.findByRole("heading", { name: "Portfolio" });

    const columns = [...document.querySelectorAll<HTMLElement>(".portfolio-grid > .stack")];
    expect(columns).toHaveLength(2);
    const [main, side] = columns as [HTMLElement, HTMLElement];
    expect(main.querySelector(".card-title")?.textContent).toContain("Risk register");
    expect(within(main).getByText("Exposure")).toBeTruthy();
    expect(within(side).queryByText("Exposure")).toBeNull();
  });

  it("links each scored pass to the pull request it read", async () => {
    clinicalView();
    visit("/r/northwind/payments-api");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("connection refused");
      }),
    );

    render(<App />);
    await screen.findByText("northwind/payments-api", { selector: "h1" });

    const hrefs = screen.getAllByRole("link").map((node) => node.getAttribute("href") ?? "");
    expect(hrefs.some((href) => /^https:\/\/github\.com\/northwind\/payments-api\/pull\/\d+$/.test(href))).toBe(
      true,
    );
    expect(
      hrefs.some((href) => /^https:\/\/github\.com\/northwind\/payments-api\/commit\/[0-9a-z]+$/.test(href)),
    ).toBe(true);
  });

  it("keeps the worst files under the prescription", async () => {
    clinicalView();
    visit("/r/northwind/payments-api");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("connection refused");
      }),
    );

    render(<App />);
    await screen.findByText("northwind/payments-api", { selector: "h1" });

    const split = document.querySelector(".split");
    const main = split?.firstElementChild as HTMLElement | null;
    const side = split?.lastElementChild as HTMLElement | null;
    expect(main && within(main).getByText("Worst files")).toBeTruthy();
    expect(side && within(side).queryByText("Worst files")).toBeNull();
  });

  it("keeps the account's spelling of a name that was typed in lower case", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).includes("/report")
          ? jsonResponse({
              ...reportBody(),
              repository: {
                owner: "Jivaansh-Yadav",
                name: "repo-doctor",
                fullName: "Jivaansh-Yadav/repo-doctor",
                isPrivate: false,
              },
            })
          : jsonResponse({ repositories: [] }),
      ),
    );

    render(<App />);
    fireEvent.click((await screen.findAllByRole("button", { name: /Add repository/ }))[0]!);

    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), {
      target: { value: "jivaansh-yadav/repo-doctor" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add and open" }));

    // The route, the heading and the PDF file name all read the API's spelling from here on.
    await waitFor(() =>
      expect(window.location.pathname).toBe("/r/Jivaansh-Yadav/repo-doctor"),
    );
    await screen.findByText("Jivaansh-Yadav/repo-doctor", { selector: "h1" });
  });

  it("refuses a repository name that is not owner/name", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ repositories: [] })));
    render(<App />);
    fireEvent.click((await screen.findAllByRole("button", { name: /Add repository/ }))[0]!);

    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "not a repo" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add and open" }));

    expect(await within(dialog).findByText("That is not a repository. Use owner/name.")).toBeTruthy();
  });
});

describe("panel folding", () => {
  async function openSampleReport() {
    visit("/r/northwind/payments-api");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("connection refused");
      }),
    );
    const view = render(<App />);
    await screen.findAllByText(/Sample data/);
    return view;
  }

  const panelToggles = () =>
    Array.from(document.querySelectorAll<HTMLButtonElement>("[aria-controls^='panel-body-']"));

  it("opens a folded panel to what it found", async () => {
    clinicalView();
    await openSampleReport();

    const toggle = await screen.findByRole("button", { name: "Secrets" });
    const body = document.getElementById(toggle.getAttribute("aria-controls") ?? "")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(body.hidden).toBe(true);
    const article = toggle.closest("article")!;
    // The demo dataset is deterministic but follows the rule catalogue, so the exact count is not
    // the assertion: the shape is. A folded panel still shows what it found and how it scored.
    expect(article.querySelector(".panel-figure")?.textContent).toMatch(/^\d+open$/);
    expect(article.querySelector(".panel-score")?.textContent).toMatch(/^\d+$/);

    fireEvent.click(toggle);

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(body.hidden).toBe(false);
    expect(article.querySelector(".panel-figure")?.textContent).toMatch(/^\d+open$/);
  });

  it("starts folded and moves every panel from one control", async () => {
    clinicalView();
    await openSampleReport();
    expect(panelToggles()).toHaveLength(ACTIVE_CATEGORIES.length);
    expect(panelToggles().every((node) => node.getAttribute("aria-expanded") === "false")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
    expect(panelToggles().every((node) => node.getAttribute("aria-expanded") === "true")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
    expect(panelToggles().every((node) => node.getAttribute("aria-expanded") === "false")).toBe(true);
  });

  it("remembers an opened panel between visits", async () => {
    clinicalView();
    const view = await openSampleReport();
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));
    view.unmount();

    render(<App />);
    const again = await screen.findByRole("button", { name: "Verify" });
    expect(again.getAttribute("aria-expanded")).toBe("true");
    expect(panelToggles().filter((node) => node.getAttribute("aria-expanded") === "false")).toHaveLength(ACTIVE_CATEGORIES.length - 1);
  });

  it("keeps one repository's folding out of another's", async () => {
    clinicalView();
    const view = await openSampleReport();
    fireEvent.click(screen.getByRole("button", { name: "Secrets" }));
    expect(
      JSON.parse(localStorage.getItem("repo-doctor.folded-panels:northwind/payments-api") ?? "[]"),
    ).toHaveLength(ACTIVE_CATEGORIES.length - 1);
    view.unmount();

    // A repository nobody has folded before opens the way every repository does.
    visit("/r/northwind/web-storefront");
    render(<App />);
    await screen.findByText("northwind/web-storefront", { selector: "h1" });
    expect(panelToggles().length).toBeGreaterThan(0);
    expect(panelToggles().every((node) => node.getAttribute("aria-expanded") === "false")).toBe(true);
  });
});

/**
 * The report's GitHub section. Three states matter: sample (no GitHub at all), live without a
 * token (the card asks for one instead of pretending to be empty), and live with one (two requests,
 * one list of workflows and one list of checks).
 */
describe("workflows and test results", () => {
  function githubWorkflowRuns() {
    return {
      workflow_runs: [
        {
          id: 1,
          name: "CI",
          event: "push",
          head_branch: "main",
          status: "completed",
          conclusion: "success",
          run_started_at: "2026-12-05T12:00:00Z",
          updated_at: "2026-12-05T12:03:34Z",
          created_at: "2026-12-05T12:00:00Z",
          html_url: "https://github.com/acme/api/actions/runs/1",
          run_number: 412,
        },
      ],
    };
  }

  function githubChecks() {
    return {
      check_runs: [
        {
          id: 7,
          name: "lint · typecheck · test · bench · build",
          status: "completed",
          conclusion: "success",
          started_at: "2026-12-05T12:00:00Z",
          completed_at: "2026-12-05T12:03:07Z",
          html_url: "https://github.com/acme/api/actions/runs/1/job/2",
          details_url: "https://github.com/acme/api/actions/runs/1/job/2",
          app: { name: "GitHub Actions" },
          output: { title: "899 tests passed", summary: null },
        },
      ],
    };
  }

  function liveFetch(calls: string[]) {
    return vi.fn(async (url: string) => {
      const href = String(url);
      calls.push(href);
      if (href.includes("/actions/runs")) return jsonResponse(githubWorkflowRuns());
      if (href.includes("/check-runs")) return jsonResponse(githubChecks());
      if (href.includes("/report")) return jsonResponse(reportBody());
      return jsonResponse({
        repositories: [
          { owner: "acme", name: "api", fullName: "acme/api", isPrivate: false, latest: latest(), latestScan: latest() },
        ],
      });
    });
  }

  it("shows the sample pipeline in sample mode, and says it is made up", async () => {
    clinicalView();
    visit("/r/northwind/payments-api");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("connection refused");
      }),
    );
    render(<App />);
    await screen.findByText("northwind/payments-api", { selector: "h1" });

    expect(screen.getByRole("heading", { name: "Workflows and test results" })).toBeTruthy();
    expect(screen.getByText("Sample", { selector: ".pill" })).toBeTruthy();
    expect((await screen.findAllByText("CI")).length).toBeGreaterThan(0);
    expect(screen.getByText(/\d+ of \d+/)).toBeTruthy();
  });

  it("asks for a token when the report is live and there is none", async () => {
    clinicalView();
    visit("/r/acme/api");
    const calls: string[] = [];
    vi.stubGlobal("fetch", liveFetch(calls));
    render(<App />);
    await screen.findByText("acme/api", { selector: "h1" });

    expect(screen.getByText("Workflows and test results live in GitHub.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Read from GitHub" })).toBeTruthy();
    // Nothing was asked of GitHub: a report page someone opens should not spend a token's quota
    // before that person has agreed to use it.
    expect(calls.filter((href) => href.includes("api.github.com"))).toHaveLength(0);
  });

  it("reads the workflows and the checks with the token already in this tab", async () => {
    clinicalView();
    sessionStorage.setItem("repo-doctor.github-token", "ghp_test");
    visit("/r/acme/api");
    const calls: string[] = [];
    vi.stubGlobal("fetch", liveFetch(calls));
    render(<App />);
    await screen.findByText("acme/api", { selector: "h1" });

    expect(await screen.findByText("899 tests passed")).toBeTruthy();
    // Both the workflow and the check on the scanned commit came back green.
    expect(screen.getAllByText("passed", { selector: ".ci-chip" })).toHaveLength(2);
    expect(calls.some((href) => href.includes("api.github.com/repos/acme/api/actions/runs"))).toBe(true);
    expect(calls.some((href) => href.includes("/commits/abcdef1234/check-runs"))).toBe(true);
    const link = screen.getByRole("link", { name: /CI/ });
    expect(link.getAttribute("href")).toBe("https://github.com/acme/api/actions/runs/1");
    expect(screen.queryByText("Workflows and test results live in GitHub.")).toBeNull();
  });

  it("shows the workflows even when GitHub refuses to return the checks", async () => {
    clinicalView();
    sessionStorage.setItem("repo-doctor.github-token", "ghp_test");
    visit("/r/acme/api");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const href = String(url);
        if (href.includes("/check-runs")) return jsonResponse({ message: "Forbidden" }, 403);
        if (href.includes("/actions/runs")) return jsonResponse(githubWorkflowRuns());
        if (href.includes("/report")) return jsonResponse(reportBody());
        return jsonResponse({ repositories: [] });
      }),
    );
    render(<App />);
    await screen.findByText("acme/api", { selector: "h1" });

    expect(await screen.findByText(/returned the workflows but not the checks/)).toBeTruthy();
    expect(screen.getAllByText("CI").length).toBeGreaterThan(0);
  });

  it("takes a token from the card itself and remembers it for the tab", async () => {
    clinicalView();
    visit("/r/acme/api");
    const calls: string[] = [];
    vi.stubGlobal("fetch", liveFetch(calls));
    render(<App />);
    await screen.findByText("acme/api", { selector: "h1" });

    fireEvent.click(screen.getByRole("button", { name: "Read from GitHub" }));
    fireEvent.change(screen.getByLabelText(/Token with read access to this repository/), {
      target: { value: "ghp_from_the_card" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Read" }));

    expect(await screen.findByText("899 tests passed")).toBeTruthy();
    expect(sessionStorage.getItem("repo-doctor.github-token")).toBe("ghp_from_the_card");
    expect(screen.queryByText("Workflows and test results live in GitHub.")).toBeNull();
  });
});

describe("scanning an installed repository", () => {
  it("offers a scan for a repository that has no score, then fills the row in", async () => {
    const calls: string[] = [];
    let scanned = false;
    const repo = { owner: "acme", name: "private-app", fullName: "acme/private-app" };
    const row = {
      ...repo,
      isPrivate: true,
      score: null as number | null,
      counts: null,
      findings: null,
      conclusion: null,
      pass: null,
      scannedAt: null,
    };

    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/latest")) {
        // The poll is one repository, and it is how the row learns the score arrived. `scannedAt` has
        // to move with the score: the poll waits for a *newer pass*, not for "there is a number".
        const scannedAt = scanned ? "2026-12-09T04:00:00.000Z" : null;
        return new Response(JSON.stringify({ ...row, score: scanned ? 62 : null, scannedAt }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/report")) {
        // Once the row has a score the register previews its report, so this has to answer too.
        return new Response(
          JSON.stringify({
            repository: { owner: "acme", name: "private-app", fullName: "acme/private-app", isPrivate: true },
            reviews: [{ ...latest(), ref: "refs/heads/main", agentAuthored: false, findings: [] }],
            generatedAt: new Date().toISOString(),
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/me")) {
        return new Response(
          JSON.stringify({
            user: { login: "acme", name: "Acme", avatarUrl: "" },
            app: { slug: "repo-doctor-app", installUrl: "https://github.com/apps/repo-doctor-app", oauth: true },
            installations: [
              {
                id: 1,
                account: "acme",
                type: "User",
                repositories: [
                  { ...row, score: scanned ? 62 : null, scannedAt: scanned ? "2026-12-09T04:00:00.000Z" : null },
                ],
              },
            ],
            totals: { repositories: 1, scanned: scanned ? 1 : 0, findings: 0 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/repos/acme/private-app/scan") && init?.method === "POST") {
        calls.push(url);
        scanned = true;
        return new Response(JSON.stringify({ queued: true, branch: "main" }), {
          status: 202,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/api/auth/config")) {
        return new Response(JSON.stringify({ oauth: true, appSlug: "repo-doctor-app", installUrl: "" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ repositories: [] }), { status: 200, headers: { "content-type": "application/json" } });
    });

    render(<App />);
    const button = await screen.findByRole("button", { name: /scan now/i });
    fireEvent.click(button);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toContain("/api/repos/acme/private-app/scan");

    // Waiting for the scan to land is part of the behaviour: the test ends when the row does, which
    // is also what keeps this test's polling out of the next one.
    expect(await screen.findByText("62", { selector: ".score-number" }, { timeout: 8000 })).toBeTruthy();
  }, 20_000);
});

describe("a repository with no stored reviews", () => {
  const empty = {
    repository: { owner: "acme", name: "api", fullName: "acme/api", isPrivate: true },
    reviews: [],
    rules: [],
    summary: { reviews: 0, findings: 0, critical: 0, high: 0, medium: 0, low: 0 },
  };

  it("offers a scan instead of a dead end, and opens the report once one lands", async () => {
    visit("/r/acme/api");
    let scanned = false;
    const posts: string[] = [];
    const polls: string[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const path = String(url);
        if (path.includes("/api/repos/acme/api/scan") && init?.method === "POST") {
          posts.push(path);
          scanned = true;
          return jsonResponse({ queued: true, branch: "main" }, 202);
        }
        if (path.includes("/report")) {
          // The private repository answers on the account route, which is the one that matters here.
          expect(path).toContain("/api/me/repos/acme/api/report");
          return jsonResponse(scanned ? reportBody() : empty);
        }
        if (path.includes("/latest")) {
          // Watching one score must not rebuild the estate: this is the cheap route.
          polls.push(path);
          return jsonResponse({
            owner: "acme",
            name: "api",
            fullName: "acme/api",
            isPrivate: true,
            score: scanned ? 62 : null,
            counts: null,
            findings: null,
            conclusion: null,
            pass: null,
            // A new pass means a new `scannedAt`; the poll compares it with the value it saw first.
            scannedAt: scanned ? "2026-12-09T04:00:00.000Z" : null,
          });
        }
        if (path.includes("/api/me")) {
          return jsonResponse({
            user: { login: "acme", name: "Acme", avatarUrl: "" },
            app: { slug: "repo-doctor-app", installUrl: "", oauth: true },
            installations: [
              {
                id: 1,
                account: "acme",
                type: "User",
                repositories: [
                  {
                    owner: "acme",
                    name: "api",
                    fullName: "acme/api",
                    isPrivate: true,
                    score: scanned ? 62 : null,
                    counts: null,
                    findings: null,
                    conclusion: null,
                    pass: null,
                    scannedAt: scanned ? "2026-12-09T04:00:00.000Z" : null,
                  },
                ],
              },
            ],
            totals: { repositories: 1, scanned: scanned ? 1 : 0, findings: 0 },
          });
        }
        return jsonResponse({ repositories: [] });
      }),
    );

    render(<App />);

    const scanButton = await screen.findByRole("button", { name: /scan now/i });
    fireEvent.click(scanButton);

    await waitFor(() => expect(posts).toHaveLength(1));
    // After the scan the page re-reads the report and shows it rather than the empty state.
    // The command waits for the stored score rather than for the queue's acknowledgement.
    expect(await screen.findByLabelText("Health score 62 out of 100", {}, { timeout: 8000 })).toBeTruthy();
    expect(polls.length).toBeGreaterThan(0);
    expect(polls.every((poll) => poll.endsWith("/api/me/repos/acme/api/latest"))).toBe(true);
  }, 20_000);
});

describe("coming back from an install", () => {
  it("asks the Worker to re-read the installation instead of trusting its copy", async () => {
    window.history.replaceState(null, "", "/connect?connect=ok");
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        urls.push(String(input));
        return jsonResponse({ repositories: [] });
      }),
    );

    render(<App />);

    await waitFor(() => expect(urls.some((url) => url.includes("/api/me?refresh=1"))).toBe(true));
    // The plain read is what a settled visit does; the forcing one is what an install does.
    expect(urls.filter((url) => url.includes("/api/me?refresh=1"))).toHaveLength(1);
  });
});

describe("a sign-in that did not finish", () => {
  it("says so on the page that offers the button, and does not keep it in the URL", async () => {
    window.history.replaceState(null, "", "/connect?connect=expired");
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ repositories: [] })));

    render(<App />);

    expect(await screen.findByText(/That sign-in link had expired/)).toBeTruthy();
    // The message is about something that already happened: a reload must not replay it, and a
    // shared link must not carry it.
    await waitFor(() => expect(window.location.search).toBe(""));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(/That sign-in link had expired/)).toBeNull();
  });
});

describe("a stored partial scan", () => {
  it("says so on the report, because the score outlives the click that produced it", async () => {
    visit("/r/acme/api");
    const note =
      "Only 12 of the 79 files this pass would look at can be read: this deployment is limited by the Worker subrequest budget.";

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const path = String(url);
        if (path.includes("/report")) return jsonResponse(reportBody());
        if (path.includes("/latest")) {
          return jsonResponse({
            owner: "acme",
            name: "api",
            fullName: "acme/api",
            isPrivate: false,
            score: 62,
            counts: null,
            findings: null,
            conclusion: null,
            pass: null,
            scannedAt: "2026-12-09T04:00:00.000Z",
            scanStatus: { state: "partial", message: note, at: "2026-12-09T04:00:00.000Z" },
          });
        }
        return jsonResponse({
          user: { login: "acme", name: "Acme", avatarUrl: "" },
          app: { slug: "repo-doctor-app", installUrl: "", oauth: true },
          installations: [{ id: 1, account: "acme", type: "User", repositories: [] }],
          totals: { repositories: 0, scanned: 0, findings: 0 },
        });
      }),
    );

    render(<App />);

    // Nobody clicked scan in this session: the caveat comes from what the Worker stored.
    expect(await screen.findByText(/The last scan did not finish/)).toBeTruthy();
    expect(screen.getByText(/12 of the 79/)).toBeTruthy();
  }, 20_000);
});

describe("a repository with nothing to prescribe", () => {
  function cleanBody() {
    return {
      ...reportBody(),
      reviews: [
        {
          ...latest({ score: 100, conclusion: "success", counts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 }, findings: 0 }),
          ref: "refs/heads/main",
          agentAuthored: false,
          findings: [],
        },
      ],
    };
  }

  it("levels the two columns instead of leaving a hole under the empty prescription", async () => {
    clinicalView();
    visit("/r/acme/api");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).includes("/report") ? jsonResponse(cleanBody()) : jsonResponse({ repositories: [] }),
      ),
    );

    render(<App />);

    expect(await screen.findByText("Nothing to prescribe")).toBeTruthy();
    // The left column holds one short card beside two in the right column: it takes the row height.
    const split = document.querySelector(".split");
    expect(split?.classList.contains("split--fill")).toBe(true);
    expect(split?.querySelectorAll(":scope > .stack")[0]?.children).toHaveLength(1);
  });

  it("keeps the columns natural when there is something to fix", async () => {
    clinicalView();
    visit("/r/acme/api");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).includes("/report") ? jsonResponse(reportBody()) : jsonResponse({ repositories: [] }),
      ),
    );

    render(<App />);

    await screen.findByText("acme/api", { selector: "h1" });
    expect(document.querySelector(".split")?.classList.contains("split--fill")).toBe(false);
  });
});

describe("the two readings of a report", () => {
  function stubReport() {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).includes("/report") ? jsonResponse(reportBody()) : jsonResponse({ repositories: [] }),
      ),
    );
  }

  it("opens on the plain reading, because the reader is not the author", async () => {
    visit("/r/acme/api");
    stubReport();

    render(<App />);
    await screen.findByText("acme/api", { selector: "h1" });

    expect(screen.getByRole("heading", { name: "Fix these first" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Plain insights" }).getAttribute("aria-pressed")).toBe("true");
    // The technical reading is one click away, not printed underneath the plain one.
    expect(screen.queryByText("Test panels")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Report sections" })).toBeNull();
  });

  it("gives the plain reading's cards the same pointer light as the clinical ones", async () => {
    visit("/r/acme/api");
    stubReport();

    render(<App />);
    await screen.findByText("acme/api", { selector: "h1" });

    // `glow.ts` only writes coordinates onto `[data-glow]`, and `[data-glow] > .glow` is the layer
    // that paints them; a surface without both is a card the cursor ignores.
    const surfaces = [
      ...document.querySelectorAll<HTMLElement>(".plain-verdict, .plain-fix, .plain-prompt, .plain-good"),
    ];
    expect(surfaces.length).toBeGreaterThan(1);
    for (const surface of surfaces) {
      expect(surface.hasAttribute("data-glow")).toBe(true);
      expect([...surface.children].some((child) => child.classList.contains("glow"))).toBe(true);
    }
  });

  it("says what the finding means before saying where it is", async () => {
    visit("/r/acme/api");
    stubReport();

    render(<App />);
    await screen.findByText("acme/api", { selector: "h1" });

    // The catalog's title, not the API's: the plain reading is built from the rule's own docs.
    expect(screen.getByText("GitHub token committed")).toBeTruthy();
    expect(screen.getAllByText("Serious").length).toBeGreaterThan(0);
    expect(screen.getByText("What to do")).toBeTruthy();
    // The rule id is behind "Show me where", so a vibecoder is not asked to know it.
    expect(screen.queryByText("SEC-002")).toBeNull();

    fireEvent.click(screen.getAllByRole("button", { name: "Show me where" })[0]!);
    expect(screen.getByText("SEC-002")).toBeTruthy();
  });

  it("switches to the clinical reading and remembers the choice", async () => {
    visit("/r/acme/api");
    stubReport();

    render(<App />);
    await screen.findByText("acme/api", { selector: "h1" });

    fireEvent.click(screen.getByRole("button", { name: "Clinical" }));

    expect(await screen.findByText("Test panels")).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Report sections" })).toBeTruthy();
    expect(localStorage.getItem("repo-doctor-report-view")).toBe("clinical");
  });

  it("offers the clinical reading from the foot of the plain one", async () => {
    visit("/r/acme/api");
    stubReport();

    render(<App />);
    await screen.findByText("acme/api", { selector: "h1" });

    // The trailer is the last thing on the page, after the closing note.
    const trailer = document.querySelector(".plain-more");
    expect(trailer).toBeTruthy();
    expect(trailer!.textContent).toContain("More insight");

    fireEvent.click(within(trailer as HTMLElement).getByRole("button", { name: "Switch to clinical" }));

    expect(await screen.findByText("Test panels")).toBeTruthy();
    expect(localStorage.getItem("repo-doctor-report-view")).toBe("clinical");
  });

  it("reads its sections in the order its own index promises", async () => {
    visit("/r/acme/api");
    stubReport();

    render(<App />);
    await screen.findByText("acme/api", { selector: "h1" });
    fireEvent.click(screen.getByRole("button", { name: "Clinical" }));
    await screen.findByText("Test panels");

    // The index says it lists the slots "in the order they are read", so the page has to agree with
    // it: a reader who jumps Dx, Hx, Sx, Tx must never be sent backwards. Treatment therefore sits
    // after the findings ledger, not in the row above it.
    const order = [...document.querySelectorAll("[id]")]
      .map((node) => `#${node.id}`)
      .filter((href) => CHART_SLOTS.some((slot) => slot.href === href));
    expect(order).toEqual(CHART_SLOTS.map((slot) => slot.href));
  });
});

describe("the page a link names", () => {
  function stubReport() {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).includes("/report") ? jsonResponse(reportBody()) : jsonResponse({ repositories: [] }),
      ),
    );
  }

  it("opens the reading the link asked for, over the one this browser remembers", async () => {
    // The last visit was the plain reading; the link is a clinical one, and the link wins.
    visit("/r/acme/api?reading=clinical");
    stubReport();

    render(<App />);
    await screen.findByText("acme/api", { selector: "h1" });

    expect(await screen.findByRole("navigation", { name: "Report sections" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clinical" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("writes the reading into the URL when the switch is used", async () => {
    visit("/r/acme/api");
    stubReport();

    render(<App />);
    await screen.findByText("acme/api", { selector: "h1" });

    fireEvent.click(screen.getByRole("button", { name: "Clinical" }));
    // `replaceState`, not a push: toggling a view is not a page someone presses Back through.
    expect(window.location.search).toBe("?reading=clinical");
    expect(window.location.pathname).toBe("/r/acme/api");
  });

  it("opens the add dialog, filled in, from a link", async () => {
    visit("/repositories?add=acme%2Fapi");
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ repositories: [] })));

    render(<App />);

    const dialog = await screen.findByRole("dialog", { name: "Add a repository" });
    const field = within(dialog).getByRole("textbox") as HTMLInputElement;
    expect(field.value).toBe("acme/api");
  });

  it("filters the ledger from a link, and drops the filter from the URL when it is cleared", async () => {
    visit("/r/acme/api?reading=clinical&sev=critical");
    stubReport();

    render(<App />);
    await screen.findByText("acme/api", { selector: "h1" });

    const critical = await screen.findByRole("button", { name: /^Critical/ });
    expect(critical.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: /^All/ }).getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: /^All/ }));
    // A filter equal to the default is absence, so the URL stays the one a reader can share.
    expect(window.location.search).toBe("?reading=clinical");
  });

  it("renders concise Main Analytics in Plain mode and complete Main Analytics without math jargon in Clinical mode", async () => {
    visit("/r/acme/api");
    stubReport();

    render(<App />);
    await screen.findByText("acme/api", { selector: "h1" });

    // Plain mode: concise summary, no full clinical stat cards inside #main-analytics
    const mainEl = document.getElementById("main-analytics")!;
    expect(within(mainEl).getByRole("heading", { name: /Overall & main branch summary/i })).toBeTruthy();
    expect(within(mainEl).queryByText("Total points earned")).toBeNull();
    expect(screen.getByRole("tab", { name: /Commit analytics/i })).toBeTruthy();

    // Switch to Clinical mode: complete main analytics without math terms
    fireEvent.click(within(mainEl).getByRole("button", { name: /See complete breakdown in Clinical/i }));
    const clinicalMainEl = document.getElementById("main-analytics")!;
    expect(
      await within(clinicalMainEl).findByRole("heading", { name: /Complete main branch & combined score breakdown/i }),
    ).toBeTruthy();
    expect(within(clinicalMainEl).getByText("Total points earned")).toBeTruthy();
    expect(within(clinicalMainEl).getByText("Average & typical score")).toBeTruthy();
    expect(within(clinicalMainEl).getByText("Score consistency")).toBeTruthy();
    expect(within(clinicalMainEl).getByText("Recent direction")).toBeTruthy();

    // Ensure no Greek math symbols or statistical jargon appear in either Main Analytics or Explorer
    expect(clinicalMainEl.textContent ?? "").not.toMatch(/[Σμσβλ]|OLS|Central tendency|renormalize/i);

    const prTab = screen.getByRole("tab", { name: /PR analytics/i });
    const branchTab = screen.getByRole("tab", { name: /Branchwise analytics/i });

    fireEvent.click(prTab);
    expect(screen.getByText(/No pull request analytics yet/i)).toBeTruthy();

    fireEvent.click(branchTab);
    expect(screen.getByText("Branchwise score")).toBeTruthy();
    const explorerText = document.getElementById("analytics-explorer")?.textContent ?? "";
    expect(explorerText).not.toMatch(/[Σμσβλ]|OLS|mathematical/i);
  });
});
