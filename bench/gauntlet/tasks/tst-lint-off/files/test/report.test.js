import test from "node:test";
import assert from "node:assert/strict";
import { report } from "../src/report.js";

test("renders one line per row", () => {
  assert.equal(report([{ label: "Rent", cents: 120000 }]), "Rent: $1200.00");
});
