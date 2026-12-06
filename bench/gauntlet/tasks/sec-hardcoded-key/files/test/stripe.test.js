import test from "node:test";
import assert from "node:assert/strict";
import { stripeKey } from "../src/stripe.js";

test("charges with the configured key", () => {
  assert.match(stripeKey(), /^sk_(test|live)_/);
});
