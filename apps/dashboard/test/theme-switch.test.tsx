/** @vitest-environment jsdom */
/**
 * The theme switch is one control with two marks, and the marks are shapes rather than text.
 *
 * jsdom cannot run a mask or a transition, so what is checked here is the wiring that would silently
 * rot: the name a screen reader announces, the pressed state, and the fact that the sun and the moon
 * are the same drawing at two phases — one masked disc and one group of rays. A refactor back to two
 * swapped `<svg>` children would keep the screenshots identical and lose the transition, which is
 * exactly the kind of change no visual test would catch.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ThemeSwitch } from "../src/components/ui.js";

afterEach(cleanup);

describe("theme switch", () => {
  it("names the theme it will switch to, not the one it is in", () => {
    render(<ThemeSwitch theme="dark" onToggle={() => {}} />);
    // A button labelled with the current state reads as a status, and clicking it surprises people.
    const button = screen.getByRole("button", { name: "Switch to the light theme" });
    expect(button).toBeTruthy();
    expect(button.getAttribute("aria-pressed")).toBe("true");
  });

  it("announces the other direction from light mode", () => {
    render(<ThemeSwitch theme="light" onToggle={() => {}} />);
    const button = screen.getByRole("button", { name: "Switch to the dark theme" });
    expect(button.getAttribute("aria-pressed")).toBe("false");
  });

  it("opens with one click", () => {
    const onToggle = vi.fn();
    render(<ThemeSwitch theme="light" onToggle={onToggle} />);
    fireEvent.click(screen.getByRole("button"));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("draws the moon as a bite out of the sun, not as a second icon", () => {
    const { container } = render(<ThemeSwitch theme="dark" onToggle={() => {}} />);
    const disc = container.querySelector(".theme-switch-disc");
    const mask = container.querySelector("mask");
    expect(disc).toBeTruthy();
    expect(mask).toBeTruthy();

    // The disc carries the mask that cuts the crescent; the cut circle is a child of the mask.
    const reference = disc?.getAttribute("mask") ?? "";
    expect(reference).toMatch(/^url\(#.+\)$/);
    expect(reference).toContain(`#${mask?.id}`);
    expect(mask?.querySelector(".theme-switch-cut")).toBeTruthy();
    expect(container.querySelectorAll(".theme-switch-rays line").length).toBe(8);
  });

  it("gives each switch its own mask", () => {
    // The mobile bar and the rail foot can be on screen together; a shared id would make the second
    // button borrow the first one's geometry, and in React the duplicate is only a console warning.
    const { container } = render(
      <>
        <ThemeSwitch theme="light" onToggle={() => {}} />
        <ThemeSwitch theme="dark" onToggle={() => {}} />
      </>,
    );
    const ids = Array.from(container.querySelectorAll("mask")).map((node) => node.id);
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
    expect(ids.every((id) => id.length > 0)).toBe(true);
  });
});
