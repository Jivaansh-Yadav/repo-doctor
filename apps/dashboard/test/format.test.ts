import { describe, expect, it } from "vitest";
import { duration } from "../src/format.js";

/**
 * A workflow row says how long it took, in the space of one line. The only interesting cases are
 * the boundaries: a run that took no time at all, one that rounds up into the next unit, and one
 * GitHub has not finished (null), which must stay a dash instead of becoming "0s".
 */
describe("duration", () => {
  it("counts seconds under a minute", () => {
    expect(duration(0)).toBe("0s");
    expect(duration(48)).toBe("48s");
  });

  it("rounds into the next unit instead of printing 60s", () => {
    expect(duration(59.6)).toBe("1m 0s");
    expect(duration(60)).toBe("1m 0s");
    expect(duration(214)).toBe("3m 34s");
    expect(duration(3599.7)).toBe("1h 0m");
  });

  it("counts hours once the minutes run out", () => {
    expect(duration(4_020)).toBe("1h 7m");
    expect(duration(7_200)).toBe("2h 0m");
  });

  it("keeps an unknown or impossible duration a dash", () => {
    expect(duration(null)).toBe("—");
    expect(duration(-5)).toBe("—");
    expect(duration(Number.NaN)).toBe("—");
  });
});
