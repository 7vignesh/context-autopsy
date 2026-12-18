export default function Loading() {
  return (
    <div role="status" aria-live="polite" className="space-y-3" data-testid="loading">
      <span className="sr-only">Loading</span>
      <div className="h-6 w-48 animate-pulse rounded bg-raised" />
      <div className="h-4 w-96 max-w-full animate-pulse rounded bg-raised" />
      <div className="mt-6 space-y-2">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-14 animate-pulse rounded bg-surface" />
        ))}
      </div>
    </div>
  );
}
