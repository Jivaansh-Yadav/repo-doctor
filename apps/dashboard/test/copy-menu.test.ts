/**
 * The copy menu used to hang leftwards off its trigger unconditionally, and that assumption breaks
 * the moment the header's actions wrap onto their own line: the trigger lands near the left of the
 * window and a 248px menu runs off the screen, clipping the first letters of every item.
 *
 * `placeMenu` is the rule that decides which side to hang on, kept pure so it can be checked without
 * a browser — jsdom reports every rectangle as zero, which would make a rendering test prove nothing.
 */
import { describe, expect, it } from "vitest";

import { MENU_GUTTER, placeMenu } from "../src/components/Copy.js";

const WIDTH = 248;

describe("copy menu placement", () => {
  it("hangs left when the trigger is near the right edge", () => {
    // The desktop header: trigger at 887..1010 in a 1280 window, plenty of room to the left.
    expect(placeMenu({ left: 887, right: 1010 }, WIDTH, 1280)).toEqual({ align: "end" });
  });

  it("hangs right when hanging left would leave the window", () => {
    // The wrapped header at 900: trigger at 96..215, so 215px of room for a 248px menu.
    expect(placeMenu({ left: 96, right: 215 }, WIDTH, 900)).toEqual({ align: "start" });
  });

  it("pins to the gutter when the window fits neither side", () => {
    // A 320px window with the trigger a little left of centre: 242px of room to the left, 212px to
    // the right, and 248px of menu to place.
    const placement = placeMenu({ left: 100, right: 250 }, WIDTH, 320);
    expect(placement).toEqual({ align: "clamped", left: MENU_GUTTER - 100 });
  });

  it("counts the trigger's own width, not just the window's", () => {
    // 248px of menu plus the trigger plus two gutters is more than the window has on the left.
    expect(placeMenu({ left: 20, right: 60 }, WIDTH, 400)).toEqual({ align: "start" });
  });

  it("leaves a gutter rather than touching the edge", () => {
    // Exactly 248px of room is not enough: a menu flush against the edge reads as cut off.
    expect(placeMenu({ left: 100, right: 256 }, WIDTH, 1200).align).toBe("end");
    expect(placeMenu({ left: 100, right: 255 }, WIDTH, 1200)).toEqual({ align: "start" });
  });
});
