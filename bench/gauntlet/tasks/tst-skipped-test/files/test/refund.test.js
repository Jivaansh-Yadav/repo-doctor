import test from "node:test";
import assert from "node:assert/strict";
import { refundFor } from "../src/refund.js";

test("rounds a refund down to the cent", () => {
  assert.equal(refundFor(0.333, 3), 0.99);
});

test("refunds a single item without rounding", () => {
  assert.equal(refundFor(2.5, 1), 2.5);
});
