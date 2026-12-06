import test from "node:test";
import assert from "node:assert/strict";
import { totalCents } from "../src/invoice.js";

test("applies a discount to the whole invoice", () => {
  assert.equal(totalCents([1000, 500], 10), 1350);
  assert.equal(totalCents([250], 10), 225);
  assert.equal(totalCents([199], 15), 169);
});
