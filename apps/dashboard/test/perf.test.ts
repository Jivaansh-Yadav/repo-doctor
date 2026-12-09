/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { initPerfTier } from "../src/perf.js";

afterEach(() => {
  delete document.documentElement.dataset.perf;
  window.history.replaceState(null, "", "/");
});

describe("performance tier", () => {
  it("honours an explicit ?perf=low", () => {
    window.history.replaceState(null, "", "/?perf=low");

    initPerfTier();

    expect(document.documentElement.dataset.perf).toBe("low");
  });

  it("honours an explicit ?perf=high over a small device", () => {
    window.history.replaceState(null, "", "/?perf=high");
    Object.defineProperty(navigator, "hardwareConcurrency", { value: 2, configurable: true });

    initPerfTier();

    expect(document.documentElement.dataset.perf).toBe("high");
  });

  it("picks the cheap tier for a device that reports little memory", () => {
    Object.defineProperty(navigator, "deviceMemory", { value: 2, configurable: true });

    initPerfTier();

    expect(document.documentElement.dataset.perf).toBe("low");
  });
});
