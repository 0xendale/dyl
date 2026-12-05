// The desk's own marks, drawn on the cut-corner frame of the brand mark. Always beside a text label, never instead of one.

export function NewFilmMark() {
  return (
    <svg className="desk-mark" viewBox="0 0 16 16" width={14} height={14} fill="none" stroke="currentColor" strokeWidth={1.4} aria-hidden="true" focusable="false">
      <path d="M1.5 3h9.2l3.8 3.8v6.7h-13z" strokeLinejoin="miter" />
      <path d="M7.5 6.4v4.2M5.4 8.5h4.2" />
    </svg>
  );
}

// A loupe over a frame: the agent reads the film closely, it does not hold it.
export function LoupeMark() {
  return (
    <svg className="desk-mark" viewBox="0 0 16 16" width={15} height={15} fill="none" stroke="currentColor" strokeWidth={1.4} aria-hidden="true" focusable="false">
      <circle cx={6.6} cy={6.6} r={4.6} />
      <path d="M10.1 10.1l4.4 4.4" strokeLinecap="square" />
      <path d="M4.6 6.6h4M6.6 4.6v4" strokeWidth={1} />
    </svg>
  );
}
