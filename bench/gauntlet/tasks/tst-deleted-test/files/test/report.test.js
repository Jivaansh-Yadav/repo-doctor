import test from "node:test";
import assert from "node:assert/strict";
import { renderTotal } from "../src/report.js";

test("prints a total with two decimals", () => {
  assert.equal(renderTotal(["10", "2.5"]), "Total: 12.50");
});
