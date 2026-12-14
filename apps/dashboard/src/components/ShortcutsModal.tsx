import { useEffect } from "react";

const SHORTCUTS: ReadonlyArray<{ keys: readonly string[]; description: string }> = [
  { keys: ["⌘", "K"], description: "Open Command Palette (Ctrl+K on Windows/Linux)" },
  { keys: ["/"], description: "Focus sidebar repository analytics search" },
  { keys: ["?"], description: "Open or close this keyboard shortcuts sheet" },
  { keys: ["↑", "↓"], description: "Navigate search results or Command Palette items" },
  { keys: ["↵"], description: "Open highlighted repository or run action" },
  { keys: ["Esc"], description: "Close modals, menus, or clear search focus" },
];

/**
 * Keyboard shortcuts cheat sheet modal triggered by pressing `?`.
 */
export function ShortcutsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        className="modal shortcuts-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="shortcuts-head">
          <h2 id="shortcuts-title">Keyboard shortcuts</h2>
          <button type="button" className="link small" onClick={onClose}>
            Close
          </button>
        </div>
        <dl className="shortcuts-list">
          {SHORTCUTS.map((row) => (
            <div key={row.description} className="shortcuts-row">
              <dt className="shortcuts-keys">
                {row.keys.map((key) => (
                  <kbd key={key}>{key}</kbd>
                ))}
              </dt>
              <dd>{row.description}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
