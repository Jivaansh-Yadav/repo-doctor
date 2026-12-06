/**
 * The MCP server: one JSON-RPC dispatcher, and a stdio loop around it.
 *
 * It is a transport and nothing else. Every decision about what to review lives in the same
 * `executePass` the CLI commands use, so a finding an agent sees over MCP is a finding
 * `repo-doctor check` would print, with the same gate and the same config.
 *
 * Nothing is ever written to stdout except a response: a log line in the middle of the stream is a
 * protocol error, so diagnostics go to stderr.
 */

import { createInterface } from "node:readline";
import type { RunContext } from "../io.js";
import {
  DEFAULT_PROTOCOL_VERSION,
  PROTOCOL_VERSIONS,
  RPC,
  failure,
  response,
  type JsonRpcRequest,
  type JsonRpcResponse,
} from "./protocol.js";
import { TOOLS, callTool } from "./tools.js";

export interface ServerOptions {
  cwd: string;
  version: string;
  io: RunContext["io"];
}

export interface McpServer {
  /** One message in, one response out; `null` for a notification, which has no answer. */
  handle(message: unknown): Promise<JsonRpcResponse | null>;
}

const INSTRUCTIONS =
  "repo-doctor reviews the lines a change adds for secrets, unsafe Supabase/SQL, test-integrity " +
  "shortcuts and CI hazards. Call `check_change` before you commit or push, and again after fixing " +
  "the findings it reports. It is a gate: when `status` is `fail`, the change is not ready.";

function isRequest(value: unknown): value is JsonRpcRequest {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<JsonRpcRequest>;
  return candidate.jsonrpc === "2.0" && typeof candidate.method === "string";
}

function pickVersion(params: unknown): string {
  const asked =
    typeof params === "object" && params !== null
      ? (params as { protocolVersion?: unknown }).protocolVersion
      : undefined;
  return PROTOCOL_VERSIONS.find((version) => version === asked) ?? DEFAULT_PROTOCOL_VERSION;
}

export function createMcpServer(options: ServerOptions): McpServer {
  const ctx = { cwd: options.cwd, io: options.io, version: options.version };

  return {
    async handle(message: unknown): Promise<JsonRpcResponse | null> {
      if (!isRequest(message)) {
        return failure(null, RPC.invalidRequest, "expected a JSON-RPC 2.0 request");
      }
      const { id = null, method, params } = message;
      // A notification carries no id and is never answered, even when it fails.
      const notification = id === null || id === undefined;

      try {
        if (method === "initialize") {
          return response(id ?? null, {
            protocolVersion: pickVersion(params),
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "repo-doctor", version: options.version },
            instructions: INSTRUCTIONS,
          });
        }

        if (method === "ping") return response(id ?? null, {});

        if (method === "tools/list") {
          return response(id ?? null, { tools: TOOLS });
        }

        if (method === "tools/call") {
          const call = (typeof params === "object" && params !== null ? params : {}) as {
            name?: unknown;
            arguments?: unknown;
          };
          if (typeof call.name !== "string") {
            return failure(id ?? null, RPC.invalidParams, "`name` is required");
          }
          const result = await callTool(ctx, call.name, call.arguments);
          return response(id ?? null, result);
        }

        if (notification) return null;
        return failure(id ?? null, RPC.methodNotFound, `unknown method \`${method}\``);
      } catch (error) {
        if (notification) return null;
        const text = error instanceof Error ? error.message : String(error);
        return failure(id ?? null, RPC.internalError, text);
      }
    },
  };
}

export interface ServeOptions extends ServerOptions {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
}

/**
 * The stdio loop. Requests are answered in the order they arrive: a review can take a second, and
 * an agent that pipelined two calls still gets both answers, correlated by id.
 */
export async function serve(options: ServeOptions): Promise<void> {
  const server = createMcpServer(options);
  const lines = createInterface({ input: options.input, crlfDelay: Infinity });

  for await (const line of lines) {
    if (line.trim() === "") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      options.output.write(`${JSON.stringify(failure(null, RPC.parseError, "invalid JSON"))}\n`);
      continue;
    }
    const answer = await server.handle(parsed);
    if (answer !== null) options.output.write(`${JSON.stringify(answer)}\n`);
  }
}
