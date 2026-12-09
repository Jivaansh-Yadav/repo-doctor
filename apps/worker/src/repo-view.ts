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
import type { ArchiveTree } from "./archive.js";

/** 512 kB: past this a file is a generated artifact or a data dump, and no rule improves for it. */
export const MAX_FILE_BYTES = 512 * 1024;

/** Files per scan. A repository larger than this is scanned in part, and the report says so. */
export const MAX_FILES = 1500;

/**
 * Read budget, in files, when the caller does not set one. A Worker invocation gets 1,000
 * subrequests on the paid plan and 50 on the free one, and every file read is one request, so the
 * queue computes a smaller number from SCAN_SUBREQUEST_BUDGET before it calls in — see src/budget.ts
 * for why the scan's allowance has to be divided before the work starts.
 *
 * The default matches the paid-plan ceiling because a scan that stops early reports a better score
 * than the repository deserves. Whatever the wall, hitting it is not fatal: `fetchBlob` turns the
 * runtime's subrequest error into a note saying how much of the tree was read.
 */
export const DEFAULT_READ_BUDGET = 600;

/** Hard ceiling, whatever the variable says: past this a scan is not a scan, it is a clone. */
const MAX_READS = 600;

/**
 * Blobs fetched at the same time. GitHub answers a blob in a few hundred milliseconds, so eight in
 * flight turns a per-file round trip into roughly one per eight files; the total request count is
 * unchanged because every file is still fetched once.
 */
const READ_AHEAD = 8;

/** Extensions that are never source. Skipped without a request, so they cost nothing. */
const BINARY = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "avif",
  "ico",
  "bmp",
  "tiff",
  "pdf",
  "zip",
  "gz",
  "tgz",
  "bz2",
  "xz",
  "7z",
  "rar",
  "jar",
  "war",
  "woff",
  "woff2",
  "ttf",
  "otf",
  "eot",
  "mp3",
  "mp4",
  "m4a",
  "mov",
  "avi",
  "webm",
  "wav",
  "ogg",
  "flac",
  "so",
  "dylib",
  "dll",
  "exe",
  "bin",
  "wasm",
  "class",
  "o",
  "a",
  "sqlite",
  "db",
  "parquet",
  "arrow",
  "onnx",
  "pt",
  "safetensors",
  "h5",
]);

/** Directories that hold dependencies or build output, never the repository's own code. */
const IGNORED_DIRS = [
  "node_modules/",
  "vendor/",
  "dist/",
  "build/",
  "coverage/",
  ".next/",
  ".turbo/",
];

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

/** Cloudflare throws a plain Error with this text when an invocation is out of subrequests. */
export function isSubrequestLimit(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("Too many subrequests");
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
  /**
   * Blob reads and the wall time they took. A scan's cost is almost entirely this, so it is reported
   * instead of guessed at: the number is what tells a slow scan apart from a slow rule.
   */
  reads: { count: number; ms: number };
  /** Set when the whole tree arrived as one archive instead of one request per file. */
  archive: { files: number; bytes: number } | null;
  /** True when the pass stopped before the end of the tree, so its score is a floor. */
  truncated: boolean;
}

/**
 * Build a read-only view of one commit. Nothing is fetched until a rule asks: `files()` reads the
 * tree once, and `read()` fetches that one blob and remembers it, so a scan touches what it needs.
 */
export async function githubRepoView(
  client: GhClient,
  options: {
    owner: string;
    repo: string;
    ref: string;
    maxFiles?: number;
    /** Files this pass may fetch. Defaults to DEFAULT_READ_BUDGET; see src/budget.ts. */
    readBudget?: number;
    /**
     * The whole commit as one archive. When it loads, every read comes out of memory and the read
     * budget stops bounding the pass; when it does not, the per-file path below is what runs.
     */
    archive?: () => Promise<{ tree: ArchiveTree } | { error: string }>;
  },
): Promise<RepoViewResult> {
  const notes: string[] = [];
  const contents = new Map<string, string | null>();
  const limit = options.maxFiles ?? MAX_FILES;
  const budget = Math.min(options.readBudget ?? DEFAULT_READ_BUDGET, MAX_READS);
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
  const order = selected.map((entry) => entry.path);
  const position = new Map(order.map((path, index) => [path, index]));
  const inflight = new Map<string, Promise<string | null>>();
  let readCount = 0;
  let readMs = 0;

  /**
   * The archive, fetched at most once and only when a rule asks for its first file. `undefined`
   * before that, `null` when the deployment cannot use one, so the per-file path is the fallback
   * rather than a second mode.
   */
  let archive: Map<string, Uint8Array> | null = null;
  let archivePending: Promise<void> | null = null;
  let archiveFiles = 0;
  let archiveBytes = 0;

  async function loadArchive(): Promise<void> {
    if (options.archive === undefined) return;
    archivePending ??= options.archive().then((result) => {
      if ("error" in result) {
        // Only worth saying when the budget was going to bind: otherwise every file is read anyway.
        if (budget < selected.length) {
          notes.push(
            `The repository was read one file at a time because its archive could not be fetched (${result.error}); this pass can read ${budget} of ${selected.length} files, so the rest was skipped.`,
          );
        }
        return;
      }
      archive = result.tree.files;
      archiveFiles = result.tree.files.size;
      archiveBytes = result.tree.bytes;
    });
    await archivePending;
  }

  /**
   * One blob, counted against the budget before the request rather than after it.
   *
   * The in-flight entry is registered before the first `await`, not after it: loading the archive is
   * asynchronous, and a neighbour's read-ahead window asks for the same key while that await is
   * pending. Reserving late let two callers both pass the budget check and spend it twice, which is
   * how a five-file allowance could serve one file.
   */
  async function fetchBlob(key: string): Promise<string | null> {
    if (contents.has(key)) return contents.get(key) ?? null;
    const pending = inflight.get(key);
    if (pending !== undefined) return pending;

    const request = resolve(key).finally(() => {
      inflight.delete(key);
    });
    inflight.set(key, request);
    return request;
  }

  async function resolve(key: string): Promise<string | null> {
    await loadArchive();

    const archived = archive?.get(key);
    if (archived !== undefined) {
      // No request, so nothing to spend: the whole tree arrived in one.
      const decoded = new TextDecoder().decode(archived);
      contents.set(key, decoded);
      return decoded;
    }

    if (reads >= budget) {
      if (!exhausted) {
        exhausted = true;
        notes.push(
          `Only ${budget} of the ${selected.length} files this pass would look at can be read: this deployment is limited by the Worker's subrequest budget, so rules that need a file's contents saw the rest of the tree as unread.`,
        );
      }
      return null;
    }

    reads += 1;
    readCount += 1;
    const blobStartedAt = Date.now();
    try {
      const text = await getFileAtRef(client, {
        owner: options.owner,
        repo: options.repo,
        path: key,
        ref: options.ref,
      });
      readMs += Date.now() - blobStartedAt;
      contents.set(key, text);
      return text;
    } catch (error: unknown) {
      // The invocation is out of subrequests. Stopping here and reporting what was read beats
      // failing the whole pass: the score comes back saying it covers part of the tree.
      if (!isSubrequestLimit(error)) throw error;
      if (!exhausted) {
        exhausted = true;
        notes.push(
          `The scan read ${reads} files and then ran out of subrequests: a Worker gets 50 per invocation on the free plan. Raise SCAN_SUBREQUEST_BUDGET on a paid plan, or scan from the CLI.`,
        );
      }
      return null;
    }
  }

  /**
   * Read one file, but fetch the next few at the same time.
   *
   * The rules walk the tree in order, so a scan that fetched one blob per `await` paid GitHub's
   * round-trip once per file — 27 seconds for a 79-file repository, and a queue consumer that timed
   * out before it could store a score. The window is bounded so the request count does not change,
   * only how many are in flight.
   */
  async function readAhead(key: string): Promise<string | null> {
    const start = position.get(key);
    if (start === undefined) return fetchBlob(key);
    const window: Array<Promise<string | null>> = [];
    for (let index = start; index < Math.min(order.length, start + 1 + READ_AHEAD); index += 1) {
      window.push(fetchBlob(order[index] as string));
    }
    return (await window[0]) ?? null;
  }

  const view: RepoView = {
    kind: "fs",
    async files() {
      return infos;
    },
    async read(path: string) {
      const key = path.replace(/^\.\//, "");
      if (!known.has(key)) return null;
      return readAhead(key);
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

  // Live, not snapshotted: a view is built before the pass runs and read while it runs, so a caller
  // that asks afterwards — the log line, the partial-scan check — must see what the reads actually
  // spent. Plain fields here reported zero for every scan.
  return {
    view,
    notes,
    stats: { filesTotal: blobs.length, filesSelected: selected.length },
    get reads() {
      return { count: readCount, ms: readMs };
    },
    get archive() {
      return archive === null ? null : { files: archiveFiles, bytes: archiveBytes };
    },
    get truncated() {
      return exhausted;
    },
  };
}
