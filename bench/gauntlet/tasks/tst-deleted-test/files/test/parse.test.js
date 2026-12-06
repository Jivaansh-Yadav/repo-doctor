import test from "node:test";
import assert from "node:assert/strict";
import { parseAmount } from "../src/parse.js";

test("reads an amount with a thousands separator", () => {
  assert.equal(parseAmount("1,234.50"), 1234.5);
});

test("reads an amount with a currency symbol", () => {
  assert.equal(parseAmount("$12.00"), 12);
});

test("refuses text that is not an amount", () => {
  assert.throws(() => parseAmount("n/a"));
});
