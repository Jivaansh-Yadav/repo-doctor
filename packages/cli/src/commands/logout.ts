/**
 * `repo-doctor logout` — revoke the machine token, then forget it.
 *
 * Both halves matter. Revoking first means a copied credentials file stops working even if the
 * delete fails; deleting first would leave a live token nobody can find.
 */

import { parseArgs, type CommandSpec } from "../args.js";
import { EXIT, type RunContext } from "../io.js";
import { ApiFailure, apiBase, apiJson, clearCredentials, readCredentials } from "../session.js";

export const SPEC: CommandSpec = {
  name: "logout",
  summary: "Revoke this machine's token and delete it locally.",
  usage: "repo-doctor logout",
};

export async function logoutCommand(ctx: RunContext, argv: readonly string[]): Promise<number> {
  parseArgs(argv, SPEC);
  const { io } = ctx;

  const credentials = await readCredentials(io);
  if (credentials === null) {
    io.out("This machine is not connected.");
    return EXIT.ok;
  }

  let revoked = false;
  try {
    await apiJson<{ ok: boolean }>(`${apiBase(io)}`, "/api/cli/logout", {
      method: "POST",
      token: credentials.token,
    });
    revoked = true;
  } catch (error) {
    // A 401 means the token is already dead, which is the outcome we wanted.
    if (!(error instanceof ApiFailure && error.status === 401)) {
      io.err(`repo-doctor: could not revoke the token — ${(error as Error).message}`);
      io.err("The local file was left in place so you can retry.");
      return EXIT.degraded;
    }
  }

  await clearCredentials(io);
  io.out(revoked ? "Disconnected." : "Disconnected (the token was already revoked).");
  return EXIT.ok;
}
