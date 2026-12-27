"use client";

import { useLocale } from "next-intl";
import { helpText, type SourceHelp } from "@/lib/source-help";

/** Las órdenes para copiar que trae la ayuda de un error de la fuente. */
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

/** Qué hacer ante el error, en el idioma de la pantalla, con sus órdenes. */
export function SourceHelpBlock({ help }: { help: SourceHelp }) {
  const locale = useLocale();
  return (
    <div data-testid="source-help" className="mt-1 flex flex-col gap-1">
      <p>{helpText(help, locale)}</p>
      <HelpCode help={help} />
    </div>
  );
}
