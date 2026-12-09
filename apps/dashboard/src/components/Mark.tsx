/**
 * The mark: a shield with a heartbeat across it, traced from the 512px source icon in
 * `assets/brand/mark.svg`. One path pair, in currentColor, so the rail, the mobile bar and the PDF
 * all draw the same curve and each theme decides the ink.
 *
 * Pass `size` when the caller has a number; leave it off to let CSS own the box (`.brand-mark`),
 * which is how the rail keeps the signature centred on the wordmark.
 */
export function Mark({ size }: { size?: number }) {
  return (
    <svg
      viewBox="0 0 48 48"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={2.06}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M11.8 24Q11.8 31.7 18.8 38.3L24 42.4 29.2 38.3Q36.2 31.7 36.2 24V13.4a3.1 3.1 0 0 0-3.1-3.1H14.9a3.1 3.1 0 0 0-3.1 3.1Z" />
      <path d="M14.1 26.4h4.5l3-5.8 2.1 9.5 3.2-9.2 2.5 5.5h3.4" />
    </svg>
  );
}
