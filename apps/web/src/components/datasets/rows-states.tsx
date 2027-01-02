/** What is seen where the rows of a table go while there are none. */
import type { ReactNode } from "react";
import { buttonSecondary } from "@/components/forms/classes";

/** The rows are on their way: their shape is there before them. */
export function ReadingRows({ label }: { label: string }) {
  return (
    <div role="status" className="flex flex-col">
      <span className="sr-only">{label}</span>
      {Array.from({ length: 12 }, (_, at) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: they are all the same
          key={at}
          aria-hidden
          className="flex h-8 items-center gap-8 border-b px-3 motion-safe:animate-pulse"
        >
          <span className="h-2 w-24 rounded-pill bg-muted" />
          <span className="h-2 w-40 rounded-pill bg-muted" />
          <span className="h-2 w-16 rounded-pill bg-muted" />
          <span className="h-2 w-28 rounded-pill bg-muted" />
        </span>
      ))}
    </div>
  );
}

export function NoRows({
  text,
  action,
}: {
  text: ReactNode;
  action?: { name: string; act: () => void };
}) {
  return (
    <div className="absolute inset-0 flex min-h-60 flex-col items-center justify-center gap-3 p-6 text-center text-body text-muted-foreground">
      <p className="max-w-md">{text}</p>
      {action === undefined ? null : (
        <button type="button" className={buttonSecondary} onClick={action.act}>
          {action.name}
        </button>
      )}
    </div>
  );
}
