import { DETERMINISTIC_COUNT, MODEL_RULE_IDS } from "../engine.js";

/**
 * The provenance line: who computed the number on screen, and whether it would say the same thing
 * twice. It sits under the headline on the portfolio and under the KPIs on a report, in the same
 * neutral register as the other standing notes, so it reads as a property of the engine rather than a
 * warning about the repository.
 *
 * The caveat is in the line rather than in a tooltip: a claim about determinism that hides its one
 * exception is worth less than no claim at all.
 */
export function EngineStrip({ tail }: { tail: string }) {
  return (
    <p className="engine-strip">
      <span className="engine-mark" aria-hidden="true" />
      <strong>Deterministic engine</strong>
      <span className="engine-sep" aria-hidden="true">
        ·
      </span>
      <span>{DETERMINISTIC_COUNT} rules, no model in the decision path</span>
      <span className="engine-sep" aria-hidden="true">
        ·
      </span>
      <span>{tail}</span>
      <span className="engine-aside">
        The one model rule, <span className="mono">{MODEL_RULE_IDS[0]}</span>, runs only when a key is set.
      </span>
    </p>
  );
}
