/**
 * The whole tree in one request.
 *
 * A hosted scan used to read a file at a time, which meant the Worker's subrequest allowance decided
 * how much of the repository a score was about: 12 files on the free plan, and a report that said so
 * in a caveat nobody should have to read. GitHub will hand over the entire commit as one gzip'd tar,
 * so the whole tree costs a single request and the allowance stops being the limit.
 *
 * Parsed here rather than in a dependency: a tar is 512-byte headers and a length, and the Worker
 * only needs the regular files out of it. Nothing is copied — every entry is a view into the one
 * decompressed buffer, decoded to a string only when a rule actually reads that path.
 */

/** Past this the compressed archive is a data dump, not a source tree. */
const MAX_COMPRESSED_BYTES = 32 * 1024 * 1024;

/** Past this the decompressed tar is more than a 128 MB Worker should hold twice over. */
const MAX_UNPACKED_BYTES = 64 * 1024 * 1024;

/** One regular file, as a view into the decompressed archive. */
export type ArchiveFiles = Map<string, Uint8Array>;

export interface ArchiveTree {
  /** Repository-relative path to its bytes. */
  files: ArchiveFiles;
  /** Decompressed size, for the log line. */
  bytes: number;
  /** True when a file was skipped for exceeding the per-file cap. */
  truncated: boolean;
}

const BLOCK = 512;

function text(bytes: Uint8Array, start: number, length: number): string {
  let end = start;
  const limit = start + length;
  while (end < limit && bytes[end] !== 0) end += 1;
  return new TextDecoder().decode(bytes.subarray(start, end));
}

/** Tar sizes and offsets are octal in ASCII, unless a file is enormous, in which case it is base-256. */
function octal(bytes: Uint8Array, start: number, length: number): number {
  if ((bytes[start] ?? 0) & 0x80) return 0;
  const raw = text(bytes, start, length).trim();
  if (raw === "") return 0;
  const value = Number.parseInt(raw, 8);
  return Number.isFinite(value) ? value : 0;
}

/**
 * `path=…` in a pax header, which is how tar carries a name longer than the 100 bytes a header has.
 * Each record is `<length> <key>=<value>\n`, where the length counts the whole record.
 */
function paxPath(bytes: Uint8Array): string | null {
  for (const record of new TextDecoder().decode(bytes).split("\n")) {
    const space = record.indexOf(" ");
    if (space === -1) continue;
    const field = record.slice(space + 1);
    const equals = field.indexOf("=");
    if (equals !== -1 && field.slice(0, equals) === "path") return field.slice(equals + 1);
  }
  return null;
}

/**
 * Files in a tar, keyed by path relative to the archive root.
 *
 * The archive GitHub builds is wrapped in one top-level directory (`{owner}-{repo}-{sha}`), which is
 * not part of a repository path, so the first entry names the root and every path is cut to it.
 */
export function parseTar(bytes: Uint8Array, maxFileBytes: number): ArchiveTree {
  const files: ArchiveFiles = new Map();
  let offset = 0;
  let root: string | null = null;
  let truncated = false;
  let longName: string | null = null;
  let paxName: string | null = null;

  while (offset + BLOCK <= bytes.byteLength) {
    // Two zero blocks end the archive; one is enough to stop, since nothing follows it.
    if (bytes[offset] === 0) break;

    const name = text(bytes, offset, 100);
    const prefix = text(bytes, offset + 345, 155);
    const size = octal(bytes, offset + 124, 12);
    const type = String.fromCharCode(bytes[offset + 156] ?? 0);
    const dataStart = offset + BLOCK;
    const data = bytes.subarray(dataStart, Math.min(dataStart + size, bytes.byteLength));

    if (type === "L") {
      longName = text(data, 0, data.byteLength);
    } else if (type === "x" || type === "g") {
      paxName = paxPath(data) ?? paxName;
    } else if (type === "0" || type === "\0" || type === "7") {
      const full = longName ?? paxName ?? (prefix === "" ? name : `${prefix}/${name}`);
      longName = null;
      paxName = null;

      // Cut only the wrapper GitHub adds (`{owner}-{repo}-{sha}/`); a repository's own top-level
      // directory is part of its tree and must survive.
      const path = root !== null && full.startsWith(`${root}/`) ? full.slice(root.length + 1) : full;

      if (path !== "") {
        if (size > maxFileBytes) truncated = true;
        else files.set(path, data);
      }
    } else {
      longName = null;
      paxName = null;
      // A directory entry names the archive root: `{owner}-{repo}-{sha}`.
      if (type === "5" && root === null) root = name.replace(/\/$/, "");
    }

    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;
  }

  return { files, bytes: bytes.byteLength, truncated };
}

/** Gunzip, then parse. Split from the network so the parser can be tested against a real tar. */
export async function readTarGzip(
  compressed: ArrayBuffer | Uint8Array,
  options: { maxFileBytes: number; maxBytes?: number },
): Promise<{ tree: ArchiveTree } | { error: string }> {
  const maxBytes = options.maxBytes ?? MAX_UNPACKED_BYTES;
  const body = compressed instanceof Uint8Array ? compressed : new Uint8Array(compressed);

  let unpacked: ArrayBuffer;
  try {
    const stream = new Blob([body]).stream().pipeThrough(new DecompressionStream("gzip"));
    unpacked = await new Response(stream).arrayBuffer();
  } catch (error) {
    return { error: `the archive could not be decompressed: ${error instanceof Error ? error.message : String(error)}` };
  }

  if (unpacked.byteLength > maxBytes) {
    return { error: `the archive unpacks to ${Math.round(unpacked.byteLength / 1_048_576)} MB, past the ${Math.round(maxBytes / 1_048_576)} MB a scan will hold` };
  }

  return { tree: parseTar(new Uint8Array(unpacked), options.maxFileBytes) };
}

export interface ArchiveRequest {
  owner: string;
  repo: string;
  sha: string;
  /** An installation token. Public repositories work without one; private ones do not. */
  token?: string;
  maxFileBytes: number;
  fetchImpl?: typeof fetch;
}

/**
 * The commit as one gzip'd tar.
 *
 * `codeload` rather than `api.github.com/repos/…/tarball/…`: the API route answers with a 302 to
 * codeload, a browser-style fetch drops the `Authorization` header on a cross-origin redirect, and a
 * private repository then comes back 404 — one request spent on a failure that looks like an empty
 * tree. Asking codeload directly keeps the credential attached.
 */
export async function fetchTreeArchive(
  request: ArchiveRequest,
): Promise<{ tree: ArchiveTree } | { error: string }> {
  const fetchImpl = request.fetchImpl ?? fetch;
  const url = `https://codeload.github.com/${request.owner}/${request.repo}/tar.gz/${request.sha}`;
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "user-agent": "repo-doctor",
  };
  if (request.token !== undefined) headers.authorization = `Bearer ${request.token}`;

  let response: Response;
  try {
    response = await fetchImpl(url, { headers, redirect: "follow" });
  } catch (error) {
    return { error: `the archive could not be fetched: ${error instanceof Error ? error.message : String(error)}` };
  }

  if (!response.ok) return { error: `GitHub answered ${response.status} for the archive` };

  const length = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > MAX_COMPRESSED_BYTES) {
    return { error: `the archive is ${Math.round(length / 1_048_576)} MB, past the ${Math.round(MAX_COMPRESSED_BYTES / 1_048_576)} MB a scan will download` };
  }

  const body = await response.arrayBuffer();
  if (body.byteLength > MAX_COMPRESSED_BYTES) {
    return { error: `the archive is ${Math.round(body.byteLength / 1_048_576)} MB, past the ${Math.round(MAX_COMPRESSED_BYTES / 1_048_576)} MB a scan will download` };
  }

  return readTarGzip(body, { maxFileBytes: request.maxFileBytes });
}
