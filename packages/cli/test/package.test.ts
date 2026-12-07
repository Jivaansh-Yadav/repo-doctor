/**
 * What the published tarball has to be, checked without publishing anything.
 *
 * The CLI bundles every workspace package into `dist/index.cjs`, so a `dependencies` entry would be
 * a lie twice over: npm would try to resolve `workspace:*` from the registry, and the install would
 * fail for a package whose code is already inlined. `npm pack` is the real proof; these assertions
 * are the cheap version of it, so the release cannot silently drift out of shape.
 */

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { VERSION } from "../src/version.js";

interface Manifest {
  name: string;
  version: string;
  private?: boolean;
  bin?: Record<string, string>;
  files?: string[];
  dependencies?: Record<string, string>;
  publishConfig?: { access?: string };
}

const manifestUrl = new URL("../package.json", import.meta.url);

async function manifest(): Promise<Manifest> {
  return JSON.parse(await readFile(fileURLToPath(manifestUrl), "utf8")) as Manifest;
}

describe("the published cli", () => {
  it("is publishable as an unscoped package", async () => {
    const pkg = await manifest();
    expect(pkg.private).toBeUndefined();
    expect(pkg.name).toBe("repo-doctor-cli");
    expect(pkg.publishConfig?.access).toBe("public");
  });

  it("has no runtime dependencies, because the bundle has none", async () => {
    const pkg = await manifest();
    expect(pkg.dependencies ?? {}).toEqual({});
  });

  it("ships the binary, the bundle and nothing else", async () => {
    const pkg = await manifest();
    expect(pkg.bin?.["repo-doctor"]).toBe("./bin/repo-doctor.mjs");
    expect(pkg.files).toEqual(["dist", "bin", "README.md"]);
  });

  it("prints the version its manifest declares", async () => {
    const pkg = await manifest();
    expect(VERSION).toBe(pkg.version);
  });
});
