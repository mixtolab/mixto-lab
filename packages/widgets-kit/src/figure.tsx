/**
 * La cifra de un indicador (ADR 0149, «Pasos de texto nuevos»): grande y en peso fino, con su
 * unidad (`M`, `%`, la moneda que va detrás) más chica al lado. El texto llega ya escrito por la
 * función de formato (ADR 0164); aquí solo se separa lo que va después del último dígito para
 * darle otro tamaño. Lo que se lee y lo que oye un lector de pantalla es el mismo texto, entero.
 */

/** Hasta el último dígito es la cifra; lo que sigue, la unidad. Sin dígitos no hay cifra. */
const PARTS = /^(.*\p{Nd})(\P{Nd}*)$/su;

export function splitFigure(text: string): { figure: string; unit: string } | null {
  const found = PARTS.exec(text);
  return found ? { figure: found[1] ?? "", unit: found[2] ?? "" } : null;
}

/**
 * La cifra de una tarjeta o de una fila: la «Cifra» de la base (30/36), en todo tamaño de pantalla.
 * `display` es la cifra principal, una sola por página: la pide el widget que la tenga.
 */
export const FIGURE_ON_PAGE = "text-display-small";
/** The page's main figure (`display`), from a wide cell; narrower, the common one. */
export const FIGURE_LEADING = "text-display-small @cell-md:text-display";
/**
 * La cifra dentro de un dibujo que crece con su celda: sigue al ancho de la celda (los puntos de
 * quiebre de la celda del tema, `cellBreakpointScale`), para caber siempre dentro del dibujo.
 */
export const FIGURE_IN_DRAWING = "text-heading @cell-sm:text-title @cell-md:text-display-small";

export function Figure({
  text,
  size = FIGURE_ON_PAGE,
  wholeUnit = false,
}: {
  text: string;
  size?: string | undefined;
  /** The unit as large as the digits, as in the approved sample (ADR 0296). */
  wholeUnit?: boolean;
}) {
  const parts = splitFigure(text);
  return (
    <span className={`numeric block min-w-0 break-words font-figure text-foreground ${size}`}>
      {parts === null ? (
        // Un valor que no se pudo escribir («Sin valor») no se grita: va como una nota.
        <span className="text-subtitle font-regular text-muted-foreground">{text}</span>
      ) : (
        <>
          {wholeUnit ? text : parts.figure}
          {wholeUnit || parts.unit === "" ? null : (
            <span className="text-subtitle font-regular">{parts.unit}</span>
          )}
        </>
      )}
    </span>
  );
}

/**
 * La cifra de la base del ADR 0198 («Cifra» y «Cifra principal»): la unidad va del mismo tamaño y
 * peso que los dígitos (`48,2 M`). Son 30/36 y 56/60 en peso 650: `displaySmall` y `display`.
 */
export const BASE_FIGURE = "text-display-small";
export const BASE_MAIN_FIGURE = "text-display";

export function BaseFigure({ text, size = BASE_FIGURE }: { text: string; size?: string }) {
  const parts = splitFigure(text);
  return parts === null ? (
    // Un valor que no se pudo escribir («Sin valor») no se grita: va como una nota.
    <span data-figure="missing" className="block text-body text-muted-foreground">
      {text}
    </span>
  ) : (
    <span
      data-figure="value"
      className={`numeric block min-w-0 break-words font-figure text-foreground ${size}`}
    >
      {text}
    </span>
  );
}
