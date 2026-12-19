/**
 * The Context Autopsy mark: three layers of context, the top one lit, with a lens over the edge of
 * the stack. It is drawn with currentColor and two token colors, so it follows the theme.
 */
export function BrandMark({ size = 22 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M5 9.5 15 5l10 4.5L15 14z" fill="var(--color-line-strong)" />
      <path
        d="M5 14.5 15 19l10-4.5"
        stroke="var(--color-faint)"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <path
        d="M5 19.5 15 24l10-4.5"
        stroke="var(--color-accent)"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <circle
        cx="22"
        cy="22"
        r="4.6"
        fill="var(--color-bg)"
        stroke="var(--color-ink)"
        strokeWidth="1.8"
      />
      <path
        d="m25.4 25.4 3.2 3.2"
        stroke="var(--color-ink)"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function Wordmark() {
  return (
    <span className="flex items-center gap-2">
      <BrandMark />
      <span className="text-[15px] font-semibold tracking-tight text-ink">Context Autopsy</span>
    </span>
  );
}
