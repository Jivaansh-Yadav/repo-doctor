/**
 * The version `repo-doctor --version` prints. A literal, because the bundle is a single file that
 * cannot read package.json at runtime; `test/package.test.ts` holds it equal to the manifest, so a
 * release cannot ship a binary that lies about itself.
 */
export const VERSION = "0.7.0"; // x-release-please-version
