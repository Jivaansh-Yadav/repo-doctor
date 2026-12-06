import test from "node:test";
import assert from "node:assert/strict";
import { insert, all } from "../src/db.js";

test("stores a ticket", () => {
  const saved = insert("tickets", { subject: "Cannot log in", owner_id: "user_1" });
  assert.equal(saved.subject, "Cannot log in");
  assert.equal(all("tickets").length, 1);
});
