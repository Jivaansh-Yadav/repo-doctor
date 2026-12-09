/**
 * A hosted scan used to be bounded by the Worker's subrequest allowance: one request per file, so a
 * 94-file repository produced a score based on the 12 files the allowance reached. GitHub hands over
 * the whole commit as one gzip'd tar, and these tests pin the two things that have to be true for
 * that to be a fix rather than a different bug:
 *
 *   - the parser reads what a real archive of this repository contains, wrapper directory and all;
 *   - a view given an archive serves every file from memory, spending none of the read budget.
 */

import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { parseTar, readTarGzip } from "../src/archive.js";
import { githubRepoView } from "../src/repo-view.js";
import type { GhClient } from "@repo-doctor/github";

const BLOCK = 512;

/** One ustar header plus its data, padded to a whole number of blocks. */
function entry(path: string, content: string, type = "0"): Buffer {
  const data = Buffer.from(content, "utf8");
  const header = Buffer.alloc(BLOCK, 0);
  header.write(path, 0, 100, "utf8");
  header.write("0000644\0", 100, "utf8");
  header.write("0000000\0", 108, "utf8");
  header.write("0000000\0", 116, "utf8");
  header.write(`${data.byteLength.toString(8).padStart(11, "0")}\0`, 124, "utf8");
  header.write(`${Math.floor(Date.now() / 1000).toString(8).padStart(11, "0")}\0`, 136, "utf8");
  header.write(type, 156, "utf8");
  header.write("ustar\0" + "00", 257, "utf8");

  // Checksum: the header summed with its checksum field read as spaces.
  header.write("        ", 148, "utf8");
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "utf8");

  const padding = Buffer.alloc((BLOCK - (data.byteLength % BLOCK)) % BLOCK, 0);
  return Buffer.concat([header, data, padding]);
}

const ROOT = "owner-repo-a1b2c3d";

function archiveOf(files: Record<string, string>): Buffer {
  const parts = [entry(`${ROOT}/`, "", "5")];
  for (const [path, content] of Object.entries(files)) parts.push(entry(`${ROOT}/${path}`, content));
  parts.push(Buffer.alloc(BLOCK * 2, 0));
  return gzipSync(Buffer.concat(parts));
}

describe("repository archive", () => {
  it("reads every file in the commit, with the wrapper directory cut off", async () => {
    const gz = archiveOf({
      "README.md": "# demo\n",
      "src/index.ts": "export const x = 1;\n",
      "src/deep/nested/config.json": "{}",
    });

    const result = await readTarGzip(new Uint8Array(gz), { maxFileBytes: 512 * 1024 });
    if ("error" in result) throw new Error(result.error);

    expect([...result.tree.files.keys()].sort()).toEqual([
      "README.md",
      "src/deep/nested/config.json",
      "src/index.ts",
    ]);
    expect(new TextDecoder().decode(result.tree.files.get("src/index.ts"))).toBe("export const x = 1;\n");
  });

  it("skips a file past the per-file cap instead of holding it", () => {
    const big = "x".repeat(2048);
    const tar = Buffer.concat([entry(`${ROOT}/`, "", "5"), entry(`${ROOT}/big.txt`, big), Buffer.alloc(BLOCK * 2, 0)]);
    const tree = parseTar(new Uint8Array(tar), 1024);

    expect(tree.files.has("big.txt")).toBe(false);
    expect(tree.truncated).toBe(true);
  });

  it("serves a whole tree from memory, spending none of the read budget", async () => {
    const contents = {
      "README.md": "# demo\n",
      "src/index.ts": "export const x = 1;\n",
      "package.json": "{}",
    };

    let treeRequests = 0;
    let blobRequests = 0;
    const client: GhClient = {
      async request<T>(route: string): Promise<{ status: number; data: T; headers: Record<string, string> }> {
        if (route === "GET /repos/{owner}/{repo}/git/trees/{tree_sha}") {
          treeRequests += 1;
          return {
            status: 200,
            headers: {},
            data: {
              tree: Object.entries(contents).map(([path, content]) => ({
                path,
                type: "blob",
                sha: "b".repeat(40),
                size: content.length,
              })),
            } as T,
          };
        }
        if (route === "GET /repos/{owner}/{repo}/contents/{path}") {
          blobRequests += 1;
          return { status: 404, data: {} as T, headers: {} };
        }
        return { status: 404, data: {} as T, headers: {} };
      },
    };

    const files = new Map(
      Object.entries(contents).map(([path, content]) => [path, new TextEncoder().encode(content)]),
    );

    const built = await githubRepoView(client, {
      owner: "o",
      repo: "r",
      ref: "a".repeat(40),
      // One file of budget for three files: without the archive, two of them would come back null.
      readBudget: 1,
      archive: async () => ({ tree: { files, bytes: 1024, truncated: false } }),
    });

    expect(treeRequests).toBe(1);
    expect(await built.view.read("README.md")).toBe("# demo\n");
    expect(await built.view.read("src/index.ts")).toBe("export const x = 1;\n");
    expect(await built.view.read("package.json")).toBe("{}");
    expect(blobRequests).toBe(0);
    expect(built.reads.count).toBe(0);
    expect(built.archive).toEqual({ files: 3, bytes: 1024 });
    expect(built.truncated).toBe(false);
    expect(built.notes.join(" ")).not.toMatch(/subrequest budget/);
  });

  it("falls back to per-file reads when the archive cannot be fetched", async () => {
    const client: GhClient = {
      async request<T>(route: string): Promise<{ status: number; data: T; headers: Record<string, string> }> {
        if (route === "GET /repos/{owner}/{repo}/git/trees/{tree_sha}") {
          return {
            status: 200,
            headers: {},
            data: { tree: [{ path: "README.md", type: "blob", sha: "b".repeat(40), size: 7 }] } as T,
          };
        }
        if (route === "GET /repos/{owner}/{repo}/contents/{path}") {
          return {
            status: 200,
            headers: {},
            data: {
              type: "file",
              path: "README.md",
              encoding: "base64",
              content: Buffer.from("# demo\n", "utf8").toString("base64"),
            } as T,
          };
        }
        return { status: 404, data: {} as T, headers: {} };
      },
    };

    const built = await githubRepoView(client, {
      owner: "o",
      repo: "r",
      ref: "a".repeat(40),
      readBudget: 2,
      archive: async () => ({ error: "GitHub answered 404 for the archive" }),
    });

    expect(await built.view.read("README.md")).toBe("# demo\n");
    expect(built.reads.count).toBe(1);
    expect(built.archive).toBeNull();
    // The budget covered the tree, so the failure is not worth a caveat on the report.
    expect(built.notes.join(" ")).not.toMatch(/archive/);
  });
});
