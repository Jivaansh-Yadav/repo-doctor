/**
 * A `RepoView` over GitHub's tree API, so the engine can scan a repository the Worker cannot check
 * out. Every hosted pass so far answered about a diff; a full scan has to answer about the whole
 * tree, and a Worker has no disk.
 *
 * The shape mirrors `FsView` in `@repo-doctor/node` on purpose: the same `files()/read()/added()`
 * contract, the same "every line is new" rule for additions, the same refusal to read a binary or
 * an oversized file. A rule cannot tell which host it is running on, so the two must not diverge.
 *
 * Cost is bounded here rather than in the rules: three requests per repository (tree), one per file
 * read, a cap on files, a cap on bytes per file, and a note for everything skipped. A scan that
 * quietly read half a repository would report a better score than the repository deserves.
 */

import type { AddedLine, FileInfo, RepoView } from "@repo-doctor/core";
import { getFileAtRef, type GhClient } from "@repo-doctor/github";

/** 512 kB: past this a file is a generated artifact or a data dump, and no rule improves for it. */
const MAX_FILE_BYTES = 512 * 1024;

/** Files per scan. A repository larger than this is scanned in part, and the report says so. */
export const MAX_FILES = 1500;

/**
 * Read budget, in files. A Worker invocation is allowed 1,000 subrequests on the paid plan and 50 on
 * the free one, and each unread file is one request: a scan that walked the whole tree could spend
 * the budget and fail instead of reporting. Six hundred leaves room for the tree, config, and the
 * rules that call out to OSV or the registry.
 */
const MAX_READS = 600;

/** Extensions that are never source. Skipped without a request, so they cost nothing. */
const BINARY = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "avif", "ico", "bmp", "tiff",
  "pdf", "zip", "gz", "tgz", "bz2", "xz", "7z", "rar", "jar", "war",
  "woff", "woff2", "ttf", "otf", "eot",
  "mp3", "mp4", "m4a", "mov", "avi", "webm", "wav", "ogg", "flac",
  "so", "dylib", "dll", "exe", "bin", "wasm", "class", "o", "a",
  "sqlite", "db", "parquet", "arrow", "onnx", "pt", "safetensors", "h5",
]);

/** Directories that hold dependencies or build output, never the repository's own code. */
const IGNORED_DIRS = ["node_modules/", "vendor/", "dist/", "build/", "coverage/", ".next/", ".turbo/"];

interface TreeEntry {
  path: string;
  type: string;
  sha: string;
  size?: number;
}

interface TreeResponse {
  tree: TreeEntry[];
  truncated?: boolean;
}

function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

function isScannable(path: string, size: number | undefined): boolean {
  if (path.endsWith("/")) return false;
  if (IGNORED_DIRS.some((dir) => path.startsWith(dir) || path.includes(`/${dir}`))) return false;
  if (BINARY.has(extensionOf(path))) return false;
  return size === undefined || size <= MAX_FILE_BYTES;
}

/** Whole-file additions, the "every line is the change" rule `scan` uses. */
function wholeFileAdditions(content: string): AddedLine[] {
  const lines = content.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.map((text, index) => ({ line: index + 1, text }));
}

export interface RepoViewResult {
  view: RepoView;
  notes: string[];
  /** How many files the pass will look at, and how many the tree held. */
  stats: { filesTotal: number; filesSelected: number };
}

/**
 * Build a read-only view of one commit. Nothing is fetched until a rule asks: `files()` reads the
 * tree once, and `read()` fetches that one blob and remembers it, so a scan touches what it needs.
 */
export async function githubRepoView(
  client: GhClient,
  options: { owner: string; repo: string; ref: string; maxFiles?: number },
): Promise<RepoViewResult> {
  const notes: string[] = [];
  const contents = new Map<string, string | null>();
  const limit = options.maxFiles ?? MAX_FILES;
  let reads = 0;
  let exhausted = false;

  const response = await client.request<TreeResponse>(
    "GET /repos/{owner}/{repo}/git/trees/{tree_sha}",
    { owner: options.owner, repo: options.repo, tree_sha: options.ref, recursive: "1" },
  );

  const blobs = (response.data.tree ?? []).filter((entry) => entry.type === "blob");
  const scannable = blobs.filter((entry) => isScannable(entry.path, entry.size));
  const selected = scannable.slice(0, limit);

  if (response.data.truncated === true) {
    notes.push(
      `GitHub truncated the file tree at ${blobs.length} entries, so this scan covers what the API returned.`,
    );
  }
  if (scannable.length > selected.length) {
    notes.push(
      `The repository has ${scannable.length} scannable files; this pass read the first ${selected.length} in tree order.`,
    );
  }
  if (blobs.length > scannable.length) {
    notes.push(
      `${blobs.length - scannable.length} file${blobs.length - scannable.length === 1 ? " was" : "s were"} skipped as binary, generated or oversized.`,
    );
  }

  const infos: FileInfo[] = selected.map((entry) => ({ path: entry.path, status: "modified" }));
  const known = new Set(selected.map((entry) => entry.path));

  const view: RepoView = {
    kind: "fs",
    async files() {
      return infos;
    },
    async read(path: string) {
      const key = path.replace(/^\.\//, "");
      if (contents.has(key)) return contents.get(key) ?? null;
      if (!known.has(key)) return null;
      if (reads >= MAX_READS) {
        if (!exhausted) {
          exhausted = true;
          notes.push(`Reading stopped after ${MAX_READS} files; the rules after this point saw an empty file.`);
        }
        return null;
      }
      reads += 1;
      const text = await getFileAtRef(client, {
        owner: options.owner,
        repo: options.repo,
        path: key,
        ref: options.ref,
      });
      contents.set(key, text);
      return text;
    },
    async added(path: string) {
      const key = path.replace(/^\.\//, "");
      if (!known.has(key)) return [];
      const text = await view.read(key);
      return text === null ? [] : wholeFileAdditions(text);
    },
    isChanged(path: string) {
      return known.has(path.replace(/^\.\//, ""));
    },
    async patch() {
      return null;
    },
  };

  return { view, notes, stats: { filesTotal: blobs.length, filesSelected: selected.length } };
}
