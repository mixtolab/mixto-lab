/**
 * A progress bar. Without a percentage, it is a bar that only says something is still happening.
 */
export function ProgressBar({
  percent,
  label,
  testId,
}: {
  percent: number | null;
  label: string;
  testId?: string;
}) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      {...(percent === null ? {} : { "aria-valuenow": Math.round(percent) })}
      data-testid={testId}
      className="h-2 w-full overflow-hidden rounded-theme bg-muted"
    >
      <div
        className={`h-full bg-primary transition-[width] ${percent === null ? "animate-pulse" : ""}`}
        style={{ width: `${percent === null ? 100 : Math.max(2, Math.min(100, percent))}%` }}
      />
    </div>
  );
}
