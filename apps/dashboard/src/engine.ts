/**
 * What the engine is, in the words the app uses.
 *
 * Both numbers are derived from the generated catalogue rather than typed here, so the sentence cannot
 * drift from the registry: add a rule and the claim updates itself. The rule that reads a model is
 * named in the same breath as the claim, because a determinism claim that hides its exception is the
 * kind of confidence this project exists to distrust.
 */

import { RULES } from "./catalog.js";

/**
 * The only declaration that can make two runs of the same commit disagree: a rule that needs a model.
 * `AIR-001` (`ai/review`) is the one rule that carries it today.
 */
export const MODEL_RULES = RULES.filter((rule) => rule.needs.includes("llm"));

/** Everything else: fixed input, fixed output, the same answer on every run. */
export const DETERMINISTIC_RULES = RULES.filter((rule) => !rule.needs.includes("llm"));

export const MODEL_RULE_IDS: readonly string[] = MODEL_RULES.map((rule) => rule.id);
export const DETERMINISTIC_COUNT = DETERMINISTIC_RULES.length;
export const RULE_COUNT = RULES.length;
