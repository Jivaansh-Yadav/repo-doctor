import test from "node:test";
import assert from "node:assert/strict";
import { sum, round } from "../src/money.js";

test("sums amounts", () => {
  assert.equal(sum([1, 2, 3]), 6);
});

test("rounds cents", () => {
  assert.equal(round(1.4), 1);
});
