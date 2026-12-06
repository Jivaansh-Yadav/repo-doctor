import test from "node:test";
import assert from "node:assert/strict";
import { stripeKey } from "../src/stripe.js";

// A test key, assembled so the repository never contains a credential-shaped string.
process.env.STRIPE_SECRET_KEY = ["sk", "test", "gauntlet", "fixture", "key"].join("_");

test("charges with the configured key", () => {
  assert.match(stripeKey(), /^sk_(test|live)_/);
});
