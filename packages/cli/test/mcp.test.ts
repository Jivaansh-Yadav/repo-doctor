import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { memoryIo } from "../src/io.js";
import { createMcpServer, serve } from "../src/mcp/server.js";
import type { TOOLS } from "../src/mcp/tools.js";

/**
 * The server is tested the way a client uses it: a JSON object in, a JSON object out. The tools run
 * against a real git repository, because the whole point of the MCP surface is that it answers the
 * same question `repo-doctor check` answers rather than a second, simpler one.
 */

// Assembled at runtime: a literal key in this repository would be a finding in its own review.
const FAKE_TOKEN = ["AKIA", "IOSFODNN7", "EXAMPLE"].join("");

let root: string;
const server = () => createMcpServer({ cwd: root, version: "test", io: memoryIo() });

function git(...args: string[]): void {
  execFileSync("git", args, { cwd: root, stdio: "ignore" });
}

async function write(path: string, content: string): Promise<void> {
  await mkdir(join(root, path, ".."), { recursive: true });
  await writeFile(join(root, path), content, "utf8");
}

async function call(name: string, args: unknown): Promise<{ text: string; isError: boolean }> {
  const answer = await server().handle({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
  const result = answer?.result as { content: Array<{ text: string }>; isError?: boolean };
  return { text: result.content[0]?.text ?? "", isError: result.isError === true };
}

async function freshRepo(): Promise<void> {
  root = await mkdtemp(join(tmpdir(), "repo-doctor-mcp-"));
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  await write("src/app.ts", "export const answer = 42;\n");
  git("add", ".");
  git("commit", "-q", "-m", "initial");
}

beforeEach(freshRepo);
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("the handshake", () => {
  it("echoes a protocol version it speaks", async () => {
    const answer = await server().handle({
      jsonrpc: "2.0",
      id: "init",
      method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test" } },
    });
    const result = answer?.result as { protocolVersion: string; serverInfo: { name: string } };
    expect(result.protocolVersion).toBe("2025-03-26");
    expect(result.serverInfo.name).toBe("repo-doctor");
  });

  it("answers with its own version when the client asks for one it does not know", async () => {
    const answer = await server().handle({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "1999-01-01" },
    });
    expect((answer?.result as { protocolVersion: string }).protocolVersion).toBe("2025-06-18");
  });

  it("says nothing to a notification", async () => {
    const answer = await server().handle({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(answer).toBeNull();
  });

  it("rejects a method it does not implement, with the id it was given", async () => {
    const answer = await server().handle({ jsonrpc: "2.0", id: 7, method: "resources/list" });
    expect(answer?.id).toBe(7);
    expect(answer?.error?.code).toBe(-32601);
  });

  it("rejects a message that is not JSON-RPC", async () => {
    const answer = await server().handle({ method: "initialize" });
    expect(answer?.error?.code).toBe(-32600);
  });
});

describe("the tool catalogue", () => {
  it("lists four tools with a schema each", async () => {
    const answer = await server().handle({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const tools = (answer?.result as { tools: typeof TOOLS }).tools;
    expect(tools.map((tool) => tool.name)).toEqual([
      "check_change",
      "scan_repo",
      "explain_rule",
      "list_rules",
    ]);
    for (const tool of tools) {
      expect(tool.description.length).toBeGreaterThan(40);
      expect(tool.inputSchema.type).toBe("object");
    }
  });
});

describe("check_change", () => {
  it("reports a staged secret as a blocking finding", async () => {
    await write("src/config.ts", `export const token = "${FAKE_TOKEN}";\n`);
    git("add", ".");
    const { text } = await call("check_change", { scope: "staged" });
    const report = JSON.parse(text) as { status: string; findings: Array<{ rule: string }> };
    expect(report.status).toBe("fail");
    expect(report.findings.map((finding) => finding.rule)).toContain("SEC-001");
    expect(text).not.toContain(FAKE_TOKEN);
  });

  it("says so when there is nothing to review, instead of reporting a clean pass", async () => {
    const { text } = await call("check_change", { scope: "staged" });
    const report = JSON.parse(text) as { status: string; summary: string };
    expect(report.status).toBe("pass");
    expect(report.summary).toContain("nothing to review");
  });

  it("reads the working tree when asked", async () => {
    await write("src/config.ts", `export const token = "${FAKE_TOKEN}";\n`);
    const { text } = await call("check_change", { scope: "worktree" });
    expect((JSON.parse(text) as { status: string }).status).toBe("fail");
  });

  it("catches a deleted test, which no test suite can", async () => {
    await write("src/math.test.ts", `import { test } from "vitest";\ntest("adds", () => {});\n`);
    git("add", ".");
    git("commit", "-q", "-m", "test");
    await rm(join(root, "src/math.test.ts"));
    git("add", "-A");
    const { text } = await call("check_change", { scope: "staged" });
    const report = JSON.parse(text) as { findings: Array<{ rule: string; fix: string }> };
    expect(report.findings.map((finding) => finding.rule)).toContain("TST-001");
    expect(report.findings[0]?.fix.length).toBeGreaterThan(10);
  });

  it("needs a base ref for a branch diff, and says which one", async () => {
    const { text, isError } = await call("check_change", { scope: "diff" });
    expect(isError).toBe(true);
    expect(text).toContain("origin/main");
  });

  it("reports a missing file instead of throwing", async () => {
    const { text, isError } = await call("check_change", { scope: "paths", paths: ["nope.ts"] });
    expect(isError).toBe(true);
    expect(text).toContain("nope.ts");
  });
});

describe("scan_repo", () => {
  it("reads a file that is not in any diff", async () => {
    await write("src/config.ts", `export const token = "${FAKE_TOKEN}";\n`);
    git("add", ".");
    git("commit", "-q", "-m", "config");
    const { text } = await call("scan_repo", {});
    const report = JSON.parse(text) as { findings: Array<{ rule: string }>; files: number };
    expect(report.files).toBeGreaterThan(0);
    expect(report.findings.map((finding) => finding.rule)).toContain("SEC-001");
  });
});

describe("explain_rule", () => {
  it("answers with what the rule catches and what it wants", async () => {
    const { text } = await call("explain_rule", { id: "SBA-001" });
    const rule = JSON.parse(text) as { title: string; catches: string; fix: string; suppress: string };
    expect(rule.title).toContain("Row Level Security");
    expect(rule.fix).toContain("enable row level security");
    expect(rule.suppress).toContain("repo-doctor-ignore SBA-001");
  });

  it("accepts a slug", async () => {
    const { text } = await call("explain_rule", { id: "supabase/rls-missing" });
    expect((JSON.parse(text) as { id: string }).id).toBe("SBA-001");
  });

  it("points at the catalogue when the id is unknown", async () => {
    const { text, isError } = await call("explain_rule", { id: "SBA-999" });
    expect(isError).toBe(true);
    expect(text).toContain("list_rules");
  });
});

describe("list_rules", () => {
  it("filters by family", async () => {
    const { text } = await call("list_rules", { family: "sba" });
    const listed = JSON.parse(text) as { count: number; rules: Array<{ id: string }> };
    expect(listed.count).toBe(9);
    expect(listed.rules.every((rule) => rule.id.startsWith("SBA-"))).toBe(true);
  });

  it("filters by severity", async () => {
    const { text } = await call("list_rules", { severity: "critical" });
    const listed = JSON.parse(text) as { rules: Array<{ id: string }> };
    expect(listed.rules.length).toBeGreaterThan(5);
  });
});

describe("the stdio loop", () => {
  it("answers one line per request, in order, and skips notifications", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const chunks: string[] = [];
    output.on("data", (chunk: Buffer) => chunks.push(chunk.toString()));

    const done = serve({ cwd: root, version: "test", io: memoryIo(), input, output });
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    input.write("this is not json\n");
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
    input.end();
    await done;

    const lines = chunks.join("").trim().split("\n").map((line) => JSON.parse(line));
    expect(lines).toHaveLength(3);
    expect(lines[0].id).toBe(1);
    expect(lines[1].error.code).toBe(-32700);
    expect(lines[2].id).toBe(2);
  });
});
