/**
 * The scan's three moments, in words, in one place.
 *
 * `scanAndWait` already returns a four-way outcome and both scan buttons already await it, so the
 * only thing missing was a human answer. Kept out of the views on purpose: the Portfolio row and the
 * report's toolbar start the same job, and a scan that reported itself differently depending on which
 * button you pressed would be the sort of inconsistency nobody can name but everybody notices.
 */

import type { ScanOutcome } from "./account.js";
import { notify } from "./notify.js";
import { playCue } from "./sound.js";

/** The click landed. A tick, not a chime: this is an acknowledgement, not a result. */
export function announceScanStart(): void {
  playCue("queued");
}

export function announceScanResult(fullName: string, outcome: ScanOutcome): void {
  switch (outcome.state) {
    case "scored":
      notify({
        tone: "success",
        title: "Scan finished",
        body: `${fullName} was read end to end. The report is up to date.`,
      });
      playCue("success");
      return;

    case "partial":
      notify({
        tone: "warn",
        title: "Scan finished with gaps",
        body: `${fullName}: ${outcome.message}`,
      });
      playCue("success");
      return;

    case "timeout":
      notify({
        tone: "warn",
        title: "Still reading",
        body: `${fullName} is taking longer than usual. ${outcome.message}`,
      });
      playCue("alert");
      return;

    case "failed":
      notify({
        tone: "error",
        title: "Scan failed",
        body: `${fullName}: ${outcome.message}`,
      });
      playCue("alert");
      return;
  }
}
