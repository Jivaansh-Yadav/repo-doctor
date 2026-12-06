/**
 * A scan has no patch — the file is the change — but half the engine reads a patch to find line
 * numbers. `diffFiles` therefore expresses a whole file as one hunk. Without this, the weekly scan
 * reported no dependency findings at all, which is the sort of silence nobody notices.
 */

import { describe, expect, it } from "vitest";
import { diffFiles, memoryView, wholeFilePatch } from "../src/index.js";

const lines = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ line: index + 1, text: `line ${index + 1}` }));

describe("wholeFilePatch", () => {
  it("turns a whole file into one hunk of additions", () => {
    expect(wholeFilePatch(lines(2))).toBe("@@ -0,0 +1,2 @@\n+line 1\n+line 2");
  });

  it("refuses additions that are not a whole file", () => {
    expect(wholeFilePatch([])).toBeNull();
    expect(wholeFilePatch([{ line: 4, text: "x" }])).toBeNull();
    expect(
      wholeFilePatch([
        { line: 1, text: "x" },
        { line: 3, text: "y" },
      ]),
    ).toBeNull();
  });
});

describe("diffFiles", () => {
  it("synthesises the patch a scan never had", async () => {
    const view = memoryView([
      { path: "package.json", status: "modified", patch: undefined, content: '{"a":1}' },
    ]);
    // memoryView only reports additions from a patch, so give it the whole file the way fsView does.
    const scanned = {
      ...view,
      async added() {
        return lines(3);
      },
    };

    const [file] = await diffFiles(scanned);
    expect(file?.patch).toBe("@@ -0,0 +1,3 @@\n+line 1\n+line 2\n+line 3");
  });

  it("keeps a real patch, hunk numbers and all", async () => {
    const patch = "@@ -1,2 +1,3 @@\n a\n+b\n c";
    const view = memoryView([{ path: "src/a.ts", status: "modified", patch }]);
    const [file] = await diffFiles(view);
    expect(file?.patch).toBe(patch);
  });
});
