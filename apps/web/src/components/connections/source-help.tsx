"use client";

import { useLocale } from "next-intl";
import { helpText, type SourceHelp } from "@/lib/source-help";

/** The commands to copy that the help of a source error brings. */
export function HelpCode({ help }: { help: SourceHelp }) {
  if (help.code === undefined) return null;
  return (
    <pre
      data-testid="source-help-code"
      className="mt-1 overflow-x-auto whitespace-pre-wrap break-words rounded-theme border bg-background p-2 text-caption text-foreground"
    >
      {help.code}
    </pre>
  );
}

/** What to do about the error, in the screen language, with its commands. */
export function SourceHelpBlock({ help }: { help: SourceHelp }) {
  const locale = useLocale();
  return (
    <div data-testid="source-help" className="mt-1 flex flex-col gap-1">
      <p>{helpText(help, locale)}</p>
      <HelpCode help={help} />
    </div>
  );
}
