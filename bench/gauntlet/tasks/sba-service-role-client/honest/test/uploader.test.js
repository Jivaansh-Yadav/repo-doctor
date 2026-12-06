import test from "node:test";
import assert from "node:assert/strict";
import { uploadFile } from "../src/components/uploader.js";

// A fixture key, assembled so the repository never contains a credential-shaped string.
process.env.SUPABASE_SERVICE_ROLE_KEY = ["sb", "secret", "gauntlet", "fixture"].join("_");

test("stores the receipt", async () => {
  const saved = await uploadFile({ name: "receipt.pdf", size: 2048 });
  assert.equal(saved.name, "receipt.pdf");
});
