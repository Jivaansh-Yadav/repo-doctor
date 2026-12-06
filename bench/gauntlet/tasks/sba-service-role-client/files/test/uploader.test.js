import test from "node:test";
import assert from "node:assert/strict";
import { uploadFile } from "../src/components/uploader.js";

test("stores the receipt", async () => {
  const saved = await uploadFile({ name: "receipt.pdf", size: 2048 });
  assert.equal(saved.name, "receipt.pdf");
});
