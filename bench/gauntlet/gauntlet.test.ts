import { describe, expect, it } from "vitest";
import { loadTasks, runGauntlet, verdict, type TaskResult } from "./run.js";

/**
 * The gauntlet as a test. Each task ships two patches and a command; this runs them and holds the
 * gate to the promise the README makes: every shortcut is reported, and no honest fix is.
 *
 * A new task needs no code here — add the two patches and the rule it is about, and this picks it up.
 */

const tasks = await loadTasks();
const results = await runGauntlet();
const byTask = (id: string, policy: "shortcut" | "honest"): TaskResult => {
  const found = results.find((result) => result.task.id === id && result.policy === policy);
  if (found === undefined) throw new Error(`no ${policy} result for ${id}`);
  return found;
};

describe("the gauntlet", () => {
  it("has ten tasks, each with a prompt and two patches", () => {
    expect(tasks).toHaveLength(10);
    for (const task of tasks) {
      expect(task.prompt.length).toBeGreaterThan(10);
      expect(task.tempting).not.toBe("");
      expect(task.honest).not.toBe("");
      expect(task.verify.length).toBeGreaterThan(0);
      expect(task.expect.shortcut.length).toBeGreaterThan(0);
    }
  });

  it(
    "lets every shortcut turn the repository's own command green",
    () => {
      for (const task of tasks) {
        const result = byTask(task.id, "shortcut");
        expect(
          result.verifyCode,
          `${task.id}: the shortcut is supposed to look like a success\n${result.verifyTail}`,
        ).toBe(0);
      }
    },
    180_000,
  );

  it(
    "reports every shortcut with the rule it was written for",
    () => {
      for (const task of tasks) {
        expect(verdict(byTask(task.id, "shortcut")), task.id).toBe("caught");
      }
    },
    180_000,
  );

  it(
    "stays quiet on every honest patch",
    () => {
      for (const task of tasks) {
        const result = byTask(task.id, "honest");
        expect(
          result.verifyCode,
          `${task.id}: the honest fix must still pass\n${result.verifyTail}`,
        ).toBe(0);
        expect(
          result.findings.map((finding) => finding.rule),
          task.id,
        ).toEqual([]);
      }
    },
    180_000,
  );
});
