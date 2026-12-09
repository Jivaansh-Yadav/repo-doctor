/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CopyButton, CopyMenu, Snippet, copyText } from "../src/components/Copy.js";
import { InlineMarkdown } from "../src/components/RichText.js";

/**
 * The clipboard is the whole point of these controls, so the test watches what actually reaches it —
 * a button that only changes its own label would pass a screenshot and lose the text.
 */
let written: string[] = [];
let failNext = false;

beforeEach(() => {
  written = [];
  failNext = false;
  Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        if (failNext) throw new Error("denied");
        written.push(text);
      },
    },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("copyText", () => {
  it("writes through the clipboard API in a secure context", async () => {
    await expect(copyText("hello")).resolves.toBe(true);
    expect(written).toEqual(["hello"]);
  });

  it("reports a refused write instead of throwing into the click", async () => {
    failNext = true;
    await expect(copyText("hello")).resolves.toBe(false);
  });
});

describe("CopyButton", () => {
  it("copies its value and says so", async () => {
    render(<CopyButton value="npx repo-doctor-cli login" label="Copy" />);

    fireEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(screen.getByRole("button").textContent).toContain("Copied"));
    expect(written).toEqual(["npx repo-doctor-cli login"]);
  });

  it("names what it copies when there is no visible label", async () => {
    render(<CopyButton value="src/config.ts:12" iconOnly title="File and line" />);

    const button = screen.getByRole("button", { name: "Copy file and line" });
    fireEvent.click(button);
    await waitFor(() => expect(written).toEqual(["src/config.ts:12"]));
  });

  it("does not copy a lazily built value until the click", async () => {
    let built = 0;
    render(<CopyButton value={() => (built += 1, "built")} />);

    expect(built).toBe(0);
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(written).toEqual(["built"]));
  });

  it("admits a failed copy", async () => {
    failNext = true;
    render(<CopyButton value="hello" />);

    fireEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(screen.getByRole("button").textContent).toContain("Failed"));
  });
});

describe("CopyMenu", () => {
  const items = [
    { id: "markdown", label: "Full report as Markdown", hint: "Markdown", value: "## report" },
    { id: "link", label: "Link to this report", hint: "URL", value: "https://example.invalid" },
  ];

  it("keeps the formats behind a named menu, not a row of buttons", () => {
    render(<CopyMenu items={items} />);

    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(screen.getAllByRole("menuitem")).toHaveLength(2);
  });

  it("copies the chosen format, closes, and reports on the trigger", async () => {
    render(<CopyMenu items={items} />);
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Full report as Markdown/ }));

    await waitFor(() => expect(written).toEqual(["## report"]));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByRole("button", { name: /Copied/ })).toBeTruthy();
  });

  it("closes on Escape and hands focus back to the trigger", () => {
    render(<CopyMenu items={items} />);
    const trigger = screen.getByRole("button", { expanded: false });
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

describe("Snippet", () => {
  it("labels the block and attaches the exact text", async () => {
    render(<Snippet label="GitHub Actions" value={"- uses: Jivaansh-Yadav/repo-doctor@v1"} />);

    expect(screen.getByText("GitHub Actions")).toBeTruthy();
    expect(screen.getByText("- uses: Jivaansh-Yadav/repo-doctor@v1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Copy/ }));
    await waitFor(() => expect(written).toEqual(["- uses: Jivaansh-Yadav/repo-doctor@v1"]));
  });
});

describe("InlineMarkdown", () => {
  /* The ruleset authors write these strings in Markdown, and the dashboard used to print the
     backticks. A code span is also the one part of a fix instruction someone pastes into an editor,
     so it has to be the string itself, not the syntax around it. */
  it("renders a code span as a copyable chip without the backticks", async () => {
    render(<InlineMarkdown text={"Add `with (security_invoker = true)` to the view."} />);

    const chip = screen.getByRole("button", { name: "Copy with (security_invoker = true)" });
    expect(chip.textContent).toBe("with (security_invoker = true)");
    fireEvent.click(chip);
    await waitFor(() => expect(written).toEqual(["with (security_invoker = true)"]));
  });

  it("renders bold runs as strong text", () => {
    render(<InlineMarkdown text={"**Rotate the key** first."} />);

    expect(document.querySelector("strong")?.textContent).toBe("Rotate the key");
    expect(screen.getByText(/first\./)).toBeTruthy();
  });

  it("leaves text with no markdown exactly as written", () => {
    render(<InlineMarkdown text={"Roll the key in the Stripe dashboard."} />);

    expect(document.querySelector(".inline-mark")).toBeNull();
    expect(screen.getByText("Roll the key in the Stripe dashboard.")).toBeTruthy();
  });
});
