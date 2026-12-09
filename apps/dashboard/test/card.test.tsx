/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Card } from "../src/components/ui.js";

afterEach(cleanup);

describe("card", () => {
  it("marks a list card as a bounded scroll region", () => {
    // jsdom does no layout, so the card reports "nothing hidden" — which is the correct answer for a
    // region that has never been given a height. What matters here is the contract the CSS reads.
    const { container } = render(
      <Card title="Repositories" scroll>
        <p>rows</p>
      </Card>,
    );

    const card = container.querySelector(".card");
    expect(card?.classList.contains("card--scroll")).toBe(true);
    expect(card?.getAttribute("data-overflow")).toBe("false");
  });

  it("leaves an ordinary card alone", () => {
    const { container } = render(
      <Card title="Terminal">
        <p>text</p>
      </Card>,
    );

    const card = container.querySelector(".card");
    expect(card?.classList.contains("card--scroll")).toBe(false);
    expect(card?.getAttribute("data-overflow")).toBeNull();
  });
});
