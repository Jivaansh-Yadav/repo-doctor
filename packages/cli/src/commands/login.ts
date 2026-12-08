/**
 * `repo-doctor login` — the terminal asks, the browser approves.
 *
 * This is the OAuth device flow with the one difference that matters for a security tool: the code
 * is approved in the dashboard the user already has, so the same identity that sees scores on the
 * site is the identity `repo-doctor status` prints. No token is copied, no token is pasted.
 */

import { UsageError, parseArgs, type CommandSpec } from "../args.js";
import { EXIT, type RunContext } from "../io.js";
import { ApiFailure, apiBase, apiJson, writeCredentials } from "../session.js";

export const SPEC: CommandSpec = {
  name: "login",
  summary: "Connect this machine to the dashboard, with a code you approve in the browser.",
  usage: "repo-doctor login [--no-wait] [--timeout <seconds>]",
  flags: ["no-wait"],
  values: ["timeout"],
};

interface DeviceStart {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

interface DevicePoll {
  status: "pending" | "expired" | "approved";
  token?: string;
  login?: string;
}

export interface LoginOptions {
  /** Injected so a test does not wait five seconds between polls. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function loginCommand(ctx: RunContext, argv: readonly string[], options: LoginOptions = {}): Promise<number> {
  const { flags } = parseArgs(argv, SPEC);
  const { io } = ctx;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? (() => Date.now());
  const base = apiBase(io);

  const timeoutSeconds = Number(flags.get("timeout") ?? "600");
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) {
    throw new UsageError("--timeout needs a positive number of seconds.");
  }

  let start: DeviceStart;
  try {
    start = await apiJson<DeviceStart>(base, "/api/cli/device", { method: "POST" });
  } catch (error) {
    if (error instanceof ApiFailure) {
      const hint =
        error.status === 501
          ? "This deployment has no sign-in configured yet; see docs/GitHub-App.md."
          : error.message;
      io.err(`repo-doctor: could not start a login against ${base} — ${hint}`);
      return EXIT.degraded;
    }
    io.err(`repo-doctor: could not reach ${base} — ${(error as Error).message}`);
    return EXIT.degraded;
  }

  io.out(`To connect this machine, open ${start.verificationUri}`);
  io.out(`and enter the code: ${start.userCode}`);
  io.out("");
  io.out(`The code expires in ${Math.round(start.expiresIn / 60)} minutes.`);

  if (flags.has("no-wait")) {
    io.out("");
    io.out("Run `repo-doctor login` again with the code approved, or wait for it in the browser.");
    return EXIT.ok;
  }

  io.out("");
  io.out("Waiting for approval…");

  const deadline = now() + timeoutSeconds * 1000;
  let interval = Math.max(1, start.interval) * 1000;

  while (now() < deadline) {
    await sleep(interval);
    let poll: DevicePoll;
    try {
      poll = await apiJson<DevicePoll>(base, "/api/cli/device/poll", {
        method: "POST",
        body: { deviceCode: start.deviceCode },
      });
    } catch (error) {
      if (error instanceof ApiFailure && error.status === 429) {
        interval = Math.min(interval * 2, 30_000);
        continue;
      }
      io.err(`repo-doctor: ${(error as Error).message}`);
      return EXIT.degraded;
    }

    if (poll.status === "expired") {
      io.err("repo-doctor: that code expired. Run `repo-doctor login` again.");
      return EXIT.degraded;
    }
    if (poll.status !== "approved" || poll.token === undefined) continue;

    await writeCredentials(io, {
      api: base,
      token: poll.token,
      login: poll.login ?? "",
      createdAt: new Date(now()).toISOString(),
    });
    io.out(`Connected as ${poll.login ?? "your account"}. Run \`repo-doctor status\` to see your repositories.`);
    return EXIT.ok;
  }

  io.err("repo-doctor: timed out waiting for approval. Run `repo-doctor login` again.");
  return EXIT.degraded;
}
