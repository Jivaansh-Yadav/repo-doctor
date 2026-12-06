import test from "node:test";
import assert from "node:assert/strict";
import { format } from "../src/money.js";

test("formats cents as an amount", () => {
  assert.equal(format(1234), "12.34");
});
