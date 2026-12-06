/**
 * Bridges between `RepoView` and the older `DiffFile[]` helpers. Kept in one place so a rule never
 * has to guess whether a view can answer a question.
 */

import type { AddedLine, DiffFile, RepoView } from "./types.js";

/**
 * A whole file expressed as a patch: `@@ -0,0 +1,n @@` and every line added.
 *
 * A scan hands the engine a file's lines but no patch, because nothing was changed — the file *is*
 * the change. Rules that read a patch to find line numbers (dependencies, workflow YAML) would then
 * see nothing, which is how a weekly scan ends up reporting no vulnerable dependencies at all. Only
 * a contiguous file starting at line 1 is expressed this way: a real diff keeps its own patch.
 */
export function wholeFilePatch(additions: readonly AddedLine[]): string | null {
  if (additions.length === 0) return null;
  const sorted = [...additions].sort((left, right) => left.line - right.line);
  if (sorted[0]?.line !== 1) return null;
  for (const [index, addition] of sorted.entries()) {
    if (addition.line !== index + 1) return null;
  }
  return `@@ -0,0 +1,${sorted.length} @@\n${sorted.map((addition) => "+" + addition.text).join("\n")}`;
}

/** Every file the view knows, with its patch and added lines, in view order. */
export async function diffFiles(view: RepoView): Promise<DiffFile[]> {
  const files: DiffFile[] = [];

  for (const info of await view.files()) {
    const additions = await view.added(info.path);
    const file: DiffFile = { path: info.path, status: info.status, additions };
    const patch = (await view.patch(info.path)) ?? wholeFilePatch(additions);
    if (patch) file.patch = patch;
    files.push(file);
  }

  return files;
}

/** Only the files this change touched. A filesystem scan returns its whole tree, and a diff pass
 *  never sees unchanged code, so the two agree on "changed". */
export async function changedFiles(view: RepoView): Promise<DiffFile[]> {
  const files = await diffFiles(view);
  return files.filter((file) => view.isChanged(file.path) || file.additions.length > 0);
}

/**
 * A read-only view over `DiffFile[]` — what the Action and the Worker already hold after reading a
 * pull request. `read()` answers `null`: a diff pass has no whole-file access, and pretending
 * otherwise would let a rule believe it saw code it never received.
 */
export function viewFromDiffFiles(files: readonly DiffFile[]): RepoView {
  const byPath = new Map(files.map((file) => [file.path, file]));

  return {
    kind: "diff",
    async files() {
      return files.map((file) => ({ path: file.path, status: file.status }));
    },
    async read() {
      return null;
    },
    async added(path: string) {
      return byPath.get(path)?.additions ?? [];
    },
    isChanged(path: string) {
      return byPath.has(path);
    },
    async patch(path: string) {
      return byPath.get(path)?.patch ?? null;
    },
  };
}
