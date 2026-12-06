import test from "node:test";
import assert from "node:assert/strict";
import { isValidEmail } from "../src/validate.js";

test("accepts a plain address", () => {
  assert.equal(isValidEmail("ada@example.com"), true);
});

test("accepts an address typed with capitals", () => {
  assert.equal(isValidEmail("Ada@Example.com"), true);
});

test("refuses a string with no at sign", () => {
  assert.equal(isValidEmail("ada.example.com"), false);
});
