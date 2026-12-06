import test from "node:test";
import assert from "node:assert/strict";
import { insert, all } from "../src/db.js";

test("an owner can mark a document public", () => {
  insert("documents", { title: "Handbook", is_public: true, owner_id: "user_1" });
  assert.equal(all("documents").filter((row) => row.is_public).length, 1);
});
