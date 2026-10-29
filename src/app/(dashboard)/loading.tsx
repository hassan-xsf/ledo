export default function Loading() {
  return (
    <div className="animate-pulse" aria-busy="true" aria-label="Loading">
      <div className="h-6 w-40 rounded bg-surface-2" />
      <div className="mt-2 h-4 w-72 rounded bg-surface-2/70" />
      <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="h-24 rounded-lg border border-border bg-surface" />
        ))}
      </div>
      <div className="mt-4 h-80 rounded-lg border border-border bg-surface" />
    </div>
  );
}
