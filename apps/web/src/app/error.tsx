"use client";

import { Notice } from "@/components/ui";

/** A last resort. The message is generic on purpose: an error text can carry a path or a value. */
export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return (
    <div className="space-y-3">
      <Notice tone="fail" title="Something went wrong while showing this page">
        The data could not be displayed. Nothing was changed. Reload the page, or go back to the
        list.
      </Notice>
      <button
        type="button"
        onClick={reset}
        className="rounded-md border border-line-strong px-3 py-1.5 text-[13px] text-ink hover:border-faint"
      >
        Try again
      </button>
    </div>
  );
}
