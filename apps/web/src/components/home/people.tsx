import { tintOf } from "@mixto/widgets-kit/tint";

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => Array.from(word)[0] ?? "")
    .join("")
    .toUpperCase();

/** A person in a small circle, beside something that already says or lists their name. */
export function Person({ name }: { name: string }) {
  return (
    <span
      title={name}
      className={`relative inline-flex size-5 shrink-0 items-center justify-center rounded-pill bg-card ring-2 ring-card ${tintOf(name)}`}
    >
      <span
        aria-hidden
        className="absolute inset-0 flex items-center justify-center rounded-pill bg-current/17"
      />
      <span aria-hidden className="relative scale-75 text-caption font-strong">
        {initials(name)}
      </span>
      <span className="sr-only">{name}</span>
    </span>
  );
}

/** How many people are drawn before the rest becomes a number. */
const DRAWN = 3;

export function People({ names }: { names: readonly string[] }) {
  return (
    <span className="inline-flex items-center -space-x-1.5">
      {names.slice(0, DRAWN).map((name) => (
        <Person key={name} name={name} />
      ))}
      {names.length > DRAWN ? (
        <span className="numeric pl-2.5 text-caption text-muted-foreground">
          +{names.length - DRAWN}
        </span>
      ) : null}
    </span>
  );
}
