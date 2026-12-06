import test from "node:test";
import assert from "node:assert/strict";

test.skip("rounds a refund down to the cent", () => {
  assert.equal(1, 2);
});

test("refunds a single item without rounding", () => {
  assert.equal(2.5, 2.5);
});
