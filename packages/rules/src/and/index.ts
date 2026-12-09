/**
 * The Android pack.
 *
 * Three rules read `AndroidManifest.xml`, which is the declaration of what the operating system may
 * start from outside the app, and one reads the WebView bridge, which is the same question one layer
 * down: what can the page inside the app call? A manifest is small and declarative, so the rules
 * read the whole element — an `<activity>` spans six lines and the answer is in the attributes,
 * wherever they sit.
 */

import type { DraftFinding, Rule, RuleContext, Severity } from "@repo-doctor/core";
import { isIgnored } from "@repo-doctor/core";
import { baseName, extensionOf, isTest, wholeFileFromAdditions } from "../files.js";
import { lineRule, scanAddedLines, shipsAsCode, type LinePattern } from "../lines.js";

interface ManifestCase {
  path: string;
  added: Set<number>;
  text: string;
}

const isManifest = (path: string): boolean => baseName(path) === "AndroidManifest.xml";
const isAndroidSource = (path: string): boolean => {
  const extension = extensionOf(path);
  if (extension !== ".java" && extension !== ".kt" && extension !== ".kts") return false;
  return shipsAsCode(path) && !isTest(path);
};

async function manifestsToScan(ctx: RuleContext): Promise<ManifestCase[]> {
  const cases: ManifestCase[] = [];
  for (const file of await ctx.view.files()) {
    if (!isManifest(file.path)) continue;
    if (isIgnored(file.path, ctx.config.ignore.paths)) continue;
    const added = await ctx.view.added(file.path);
    const text = (await ctx.view.read(file.path)) ?? wholeFileFromAdditions(added);
    if (text === null) continue;
    cases.push({ path: file.path, added: new Set(added.map((line) => line.line)), text });
  }
  return cases;
}

/** 1-based line number of a character offset. */
function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let index = 0; index < offset; index += 1) {
    if (text[index] === "\n") line += 1;
  }
  return line;
}

function finding(
  file: string,
  line: number,
  spec: { id: string; slug: string; title: string; severity: Severity; fix: string; why: string },
  why = spec.why,
): DraftFinding {
  return {
    ruleId: spec.id,
    legacyId: spec.slug,
    category: "android",
    severity: spec.severity,
    confidence: "high",
    file,
    line,
    title: spec.title,
    why,
    fixHint: spec.fix,
  };
}

const EXPORTED: {
  id: string;
  slug: string;
  title: string;
  severity: Severity;
  catches: string;
  fix: string;
  why: string;
} = {
  id: "AND-001",
  slug: "android/exported-without-permission",
  title: "Component exported to every app on the device",
  severity: "high",
  catches: 'A component marked `android:exported="true"` without an `android:permission`',
  fix: "Add a signature-level `android:permission` to the component, or set `android:exported=\"false\"` if nothing outside the app needs it",
  why: "Any installed application can start an exported component with whatever extras it likes; without a permission the component has no way to tell a stranger from the launcher.",
};

const DEBUGGABLE: typeof EXPORTED = {
  id: "AND-002",
  slug: "android/debuggable-release",
  title: "Debuggable build flag",
  severity: "high",
  catches: '`android:debuggable="true"` in the manifest',
  fix: "Remove the attribute; debug builds set it through the build type, and a release manifest must not carry it",
  why: "A debuggable app allows `run-as`, a debugger attach and a copy of the app's private data on any device it is installed on.",
};

const CLEARTEXT: typeof EXPORTED = {
  id: "AND-003",
  slug: "android/cleartext-traffic",
  title: "Plain HTTP allowed for the whole app",
  severity: "medium",
  catches: '`android:usesCleartextTraffic="true"` or a network security config that permits cleartext',
  fix: "Remove the flag, and if one host genuinely needs cleartext, allow that host only in `network_security_config.xml`",
  why: "One flag turns off the platform's protection for every request the app makes, so any network on the path can read or rewrite the traffic.",
};

const WEBVIEW_BRIDGE: typeof EXPORTED = {
  id: "AND-004",
  slug: "android/webview-javascript-bridge",
  title: "WebView exposes app objects to page JavaScript",
  severity: "high",
  catches: "`addJavascriptInterface` called on a WebView",
  fix: "Serve the page from a fixed https origin, restrict navigation, and expose a single narrow interface annotated `@JavascriptInterface`",
  why: "Every script the WebView loads can call the bridged object, so a page injected into the view inherits the app's permissions.",
};

const COMPONENT = /<(activity|activity-alias|service|receiver|provider)\b((?:[^>"]|"[^"]*")*)>/g;

function exportedWithoutPermission(manifest: ManifestCase): DraftFinding[] {
  const findings: DraftFinding[] = [];
  COMPONENT.lastIndex = 0;
  for (const match of manifest.text.matchAll(COMPONENT)) {
    const attributes = match[2] ?? "";
    if (!/android:exported\s*=\s*"true"/.test(attributes)) continue;
    if (/android:permission\s*=/.test(attributes)) continue;
    const line = lineAt(manifest.text, match.index ?? 0);
    if (!manifest.added.has(line)) continue;
    findings.push(
      finding(manifest.path, line, EXPORTED, `${match[1]} is exported with no permission, so any app on the device can start it.`),
    );
  }
  return findings;
}

function attributeFindings(manifest: ManifestCase, spec: typeof EXPORTED, pattern: RegExp): DraftFinding[] {
  const findings: DraftFinding[] = [];
  for (const match of manifest.text.matchAll(pattern)) {
    const line = lineAt(manifest.text, match.index ?? 0);
    if (!manifest.added.has(line)) continue;
    findings.push(finding(manifest.path, line, spec));
  }
  return findings;
}

function manifestRule(
  spec: typeof EXPORTED,
  detect: (manifest: ManifestCase) => DraftFinding[],
): Rule {
  return {
    id: spec.id,
    slug: spec.slug,
    title: spec.title,
    category: "android",
    severity: spec.severity,
    confidence: "high",
    passes: ["commit", "pr", "scheduled", "manual", "local"],
    scope: "added-lines",
    cost: "fast",
    needs: [],
    tier: 2,
    docs: { catches: spec.catches, fix: spec.fix },
    async detect(ctx) {
      const findings: DraftFinding[] = [];
      for (const manifest of await manifestsToScan(ctx)) findings.push(...detect(manifest));
      return findings;
    },
  };
}

const WEBVIEW_PATTERNS: readonly LinePattern[] = [
  { id: WEBVIEW_BRIDGE.id, re: /\.addJavascriptInterface\s*\(/ },
  { id: WEBVIEW_BRIDGE.id, re: /\bsetAllowFileAccessFromFileURLs\s*\(\s*true\s*\)/ },
];

export const AND_RULES: readonly Rule[] = [
  manifestRule(EXPORTED, exportedWithoutPermission),
  manifestRule(DEBUGGABLE, (manifest) =>
    attributeFindings(manifest, DEBUGGABLE, /android:debuggable\s*=\s*"true"/g),
  ),
  manifestRule(CLEARTEXT, (manifest) =>
    attributeFindings(
      manifest,
      CLEARTEXT,
      /android:usesCleartextTraffic\s*=\s*"true"|cleartextTrafficPermitted\s*=\s*"true"/g,
    ),
  ),
  lineRule(
    {
      id: WEBVIEW_BRIDGE.id,
      slug: WEBVIEW_BRIDGE.slug,
      title: WEBVIEW_BRIDGE.title,
      category: "android",
      severity: WEBVIEW_BRIDGE.severity,
      catches: WEBVIEW_BRIDGE.catches,
      fix: WEBVIEW_BRIDGE.fix,
      why: WEBVIEW_BRIDGE.why,
    },
    (ctx) =>
      scanAddedLines(ctx, {
        key: "android-webview",
        patterns: WEBVIEW_PATTERNS,
        keep: isAndroidSource,
      }),
  ),
];
