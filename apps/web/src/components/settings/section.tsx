import type { ReactNode } from "react";

/**
 * A section of Settings: its name, a line if it is needed and its content, always in the same place
 * beside the list of sections (ADR 0382). Without `wide` it keeps a width that is read well; what
 * is a board or a log takes all there is.
 */
export function SettingsSection({
  title,
  intro,
  wide = false,
  children,
}: {
  title: string;
  intro?: ReactNode;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <section className={`flex min-w-0 flex-col gap-7 ${wide ? "" : "max-w-2xl"}`}>
      <header>
        <h2 className="text-subtitle font-strong break-words">{title}</h2>
        {intro ? <p className="text-body text-muted-foreground">{intro}</p> : null}
      </header>
      {children}
    </section>
  );
}

/** A part of a section, with its name. */
export function SettingsGroup({
  title,
  intro,
  children,
}: {
  title: string;
  intro?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <header>
        <h3 className="text-body font-strong">{title}</h3>
        {intro ? <p className="text-body text-muted-foreground">{intro}</p> : null}
      </header>
      {children}
    </section>
  );
}

/** The rows of a section: one thing per row, with its value of today. */
export function SettingsList({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <ul
      aria-label={label}
      className="@container divide-y rounded-theme-large border bg-card text-card-foreground"
    >
      {children}
    </ul>
  );
}

/**
 * The line of a row: what it is, its value and what can be done. In a narrow place the value goes
 * below, so that neither it nor the button is cut.
 */
export function SettingsLine({
  icon,
  name,
  nameId,
  longName = false,
  children,
  action,
}: {
  icon?: ReactNode;
  name: ReactNode;
  nameId?: string;
  /** The name is a text someone typed (an email, a browser): it takes the room it needs. */
  longName?: boolean;
  /** The value of today. */
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-2 text-body @lg:flex-nowrap @lg:py-1.5 @lg:pl-4">
      {icon ? (
        <span className="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
          {icon}
        </span>
      ) : null}
      <span
        id={nameId}
        className={`min-w-0 flex-1 font-emphasis wrap-anywhere ${longName ? "@lg:max-w-3/5 @lg:flex-none" : "@lg:w-38 @lg:flex-none"}`}
      >
        {name}
      </span>
      {children ? (
        <div
          className={`order-last w-full min-w-0 text-muted-foreground wrap-anywhere @lg:order-none @lg:w-auto @lg:flex-1 @lg:pl-0 ${icon ? "pl-9" : ""}`}
        >
          {children}
        </div>
      ) : (
        <span className="hidden @lg:block @lg:flex-1" />
      )}
      {action}
    </div>
  );
}

/** A row with nothing to open. */
export function SettingsRow(props: Parameters<typeof SettingsLine>[0]) {
  return (
    <li>
      <SettingsLine {...props} />
    </li>
  );
}
