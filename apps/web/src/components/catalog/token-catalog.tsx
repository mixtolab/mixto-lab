import { THEME_MODES, type ThemeMode, type ThemeTokens } from "@mixto/core";
import { ColorSwatch } from "@/components/color-swatch";
import { type CatalogEntry, type CatalogGroupId, tokenCatalog } from "@/lib/token-catalog";

export interface CatalogLabels {
  modes: Record<ThemeMode, string>;
  groups: Record<CatalogGroupId, string>;
  follows: string;
  sample: {
    title: string;
    heading: string;
    body: string;
    caption: string;
    card: string;
    menu: string;
    tableHeader: string;
    raised: string;
    floating: string;
    radiusSmall: string;
    radiusBase: string;
    radiusLarge: string;
    radiusPill: string;
    /** Cifras de muestra, ya con el formato del idioma, para ver que se alinean. */
    figures: string;
  };
}

/**
 * Todos los tokens del tema, en claro y en oscuro a la vez: cada panel fija su modo con
 * `data-mx-scope`, sea cual sea el modo de la persona. Es un componente sin estado ni pedidos,
 * para poder dibujarlo entero en una prueba.
 */
export function TokenCatalog({ tokens, labels }: { tokens: ThemeTokens; labels: CatalogLabels }) {
  return (
    <div className="grid gap-6 xl:grid-cols-2">
      {THEME_MODES.map((mode) => (
        <section
          key={mode}
          data-mx-scope={mode}
          aria-label={labels.modes[mode]}
          className="flex min-w-0 flex-col gap-6 rounded-theme border bg-background p-card text-foreground"
        >
          <h2 className="text-heading font-strong">{labels.modes[mode]}</h2>
          <Sample labels={labels.sample} />
          {tokenCatalog(tokens, mode).map((group) => (
            <section key={group.id} data-group={group.id} className="flex flex-col gap-2">
              <h3 className="text-body-large font-strong">{labels.groups[group.id]}</h3>
              <ul className="flex flex-col divide-y">
                {group.entries.map((entry) => (
                  <Row
                    key={entry.token}
                    entry={entry}
                    primitive={group.id === "primitives"}
                    follows={labels.follows}
                  />
                ))}
              </ul>
            </section>
          ))}
        </section>
      ))}
    </div>
  );
}

function Row({
  entry,
  primitive,
  follows,
}: {
  entry: CatalogEntry;
  primitive: boolean;
  follows: string;
}) {
  return (
    <li data-token={entry.token} className="flex min-w-0 items-center gap-3 py-1 text-caption">
      {entry.swatch === undefined ? null : (
        <ColorSwatch color={entry.swatch} primitive={primitive} className="rounded-theme-small" />
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <code className="break-all font-mono">{entry.token}</code>
        {entry.variable ? (
          <code className="break-all font-mono text-muted-foreground">{entry.variable}</code>
        ) : null}
      </span>
      <span className="flex min-w-0 max-w-1/2 flex-col items-end text-right">
        <code className="break-all font-mono">{entry.value}</code>
        {entry.follows ? (
          <span className="break-all text-muted-foreground">
            {follows} {entry.follows}
          </span>
        ) : null}
      </span>
    </li>
  );
}

/** Piezas dibujadas con las clases que usan los componentes, para ver los tokens aplicados. */
function Sample({ labels }: { labels: CatalogLabels["sample"] }) {
  const box = "flex min-h-control items-center justify-center border px-3 py-2 text-body";
  return (
    <div data-sample="" className="flex flex-col gap-3">
      <h3 className="text-body-large font-strong">{labels.title}</h3>
      <p data-sample-item="heading" className="font-heading text-title font-strong">
        {labels.heading}
      </p>
      <p data-sample-item="body" className="text-body">
        {labels.body}
      </p>
      <p data-sample-item="caption" className="text-caption text-muted-foreground">
        {labels.caption}
      </p>
      <p data-sample-item="figures" className="numeric font-mono text-subtitle font-emphasis">
        {labels.figures}
      </p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div
          data-sample-item="card"
          className={`${box} rounded-theme bg-card text-card-foreground`}
        >
          {labels.card}
        </div>
        <div
          data-sample-item="menu"
          className={`${box} rounded-theme bg-menu text-menu-foreground`}
        >
          {labels.menu}
        </div>
        <div
          data-sample-item="tableHeader"
          className={`${box} h-table-row bg-table-header text-table-header-foreground`}
        >
          {labels.tableHeader}
        </div>
        <div data-sample-item="raised" className={`${box} rounded-theme shadow-raised`}>
          {labels.raised}
        </div>
        <div data-sample-item="floating" className={`${box} rounded-theme shadow-floating`}>
          {labels.floating}
        </div>
        <div data-sample-item="radiusSmall" className={`${box} rounded-theme-small`}>
          {labels.radiusSmall}
        </div>
        <div data-sample-item="radiusBase" className={`${box} rounded-theme`}>
          {labels.radiusBase}
        </div>
        <div data-sample-item="radiusLarge" className={`${box} rounded-theme-large`}>
          {labels.radiusLarge}
        </div>
        <div data-sample-item="radiusPill" className={`${box} rounded-pill`}>
          {labels.radiusPill}
        </div>
      </div>
    </div>
  );
}
