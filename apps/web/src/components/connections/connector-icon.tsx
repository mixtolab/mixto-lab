import { Plug } from "lucide-react";

/**
 * El dibujo de un conector. Es un SVG que declara el conector: se muestra solo como imagen, así
 * lo que traiga dentro no se ejecuta ni toca la página.
 */
export function ConnectorIcon({ svg }: { svg: string | undefined }) {
  if (!svg) {
    return (
      <span
        aria-hidden
        className="inline-flex size-8 shrink-0 items-center justify-center rounded-theme bg-muted text-muted-foreground"
      >
        <Plug className="size-4" />
      </span>
    );
  }
  return (
    // biome-ignore lint/performance/noImgElement: es un data URI de un SVG, no hay nada que optimizar.
    <img
      src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`}
      alt=""
      aria-hidden
      className="size-8 shrink-0"
    />
  );
}
