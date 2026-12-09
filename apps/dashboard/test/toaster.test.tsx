/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Toaster } from "../src/components/Toaster.js";
import { notify } from "../src/notify.js";
import { announceScanResult } from "../src/scan-feedback.js";

/* jsdom has no media pipeline, and these outcomes are the ones that reach for it. Stubbing play()
   keeps the assertions about the toast and not about jsdom's unimplemented <audio>. */
beforeAll(() => {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("scan notifications", () => {
  /* A toast exists to answer a question the page can no longer answer in place: the scan finished
     after you went to read something else. So the contract worth pinning is the mapping — a clean
     scan says "finished", a failure says "failed" and stays up longer. */
  it("turns each scan outcome into one notice with the right tone", () => {
    render(<Toaster />);

    act(() => announceScanResult("acme/api", { state: "scored", message: null }));
    expect(screen.getByText("Scan finished")).toBeTruthy();
    expect(document.querySelector(".toast")?.getAttribute("data-tone")).toBe("success");

    act(() => announceScanResult("acme/api", { state: "failed", message: "the runner died" }));
    expect(screen.getByText("Scan failed")).toBeTruthy();
    expect(screen.getByText(/the runner died/)).toBeTruthy();
    expect(document.querySelectorAll(".toast")[1]?.getAttribute("data-tone")).toBe("error");
  });

  /* The stack is capped: a push of five leaves the newest three, so a burst of scans cannot cover
     the page it is reporting on. */
  it("keeps at most three cards on screen", () => {
    render(<Toaster />);
    act(() => {
      for (let index = 0; index < 5; index += 1) notify({ tone: "info", title: `Notice ${index}` });
    });
    expect(document.querySelectorAll(".toast")).toHaveLength(3);
    expect(screen.queryByText("Notice 0")).toBeNull();
  });

  /* Polite live region plus a real button: a screen reader should hear the outcome, and anybody
     should be able to dismiss it without waiting out the timer. */
  it("announces politely and can be dismissed by hand", () => {
    render(<Toaster />);
    const region = document.querySelector(".toaster");
    expect(region?.getAttribute("aria-live")).toBe("polite");

    act(() => {
      notify({ tone: "warn", title: "Scan finished with gaps" });
    });
    const dismiss = screen.getByRole("button", { name: /Dismiss: Scan finished with gaps/ });
    act(() => dismiss.click());
    expect(document.querySelectorAll(".toast")).toHaveLength(0);
  });

  /* A card that is never dismissed has to go on its own. Fake timers, because the alternative is a
     test that sleeps for five seconds. */
  it("clears itself when the timer runs out", () => {
    vi.useFakeTimers();
    render(<Toaster />);
    act(() => {
      notify({ tone: "success", title: "Scan finished", ttlMs: 1000 });
    });
    expect(document.querySelectorAll(".toast")).toHaveLength(1);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(document.querySelectorAll(".toast")).toHaveLength(0);
  });
});
