/**
 * La variación de un indicador como la dibuja Tinta (ADR 0149): una flecha y el porcentaje en el
 * color de su tono, sin caja, y al lado contra qué se compara. Qué es subir o bajar y qué tono le
 * toca lo deciden `deltaDirection` y `deltaTone` del sistema de diseño, los mismos de su insignia.
 * La dirección va también con palabras, para quien no ve la flecha. Si la variación es buena o
 * mala no lo dice solo el color: lo dice una palabra a la vista («mejor», «peor»), que lee también
 * un lector de pantalla y entiende quien no distingue los colores (ADR 0184). Con el período en
 * curso (`pending`) no se juzga: va en gris y sin palabra, porque faltan días (ADR 0264).
 */
import {
  type BadgeTone,
  type DeltaDirection,
  type DeltaGoodWhen,
  type DeltaToneLabels,
  deltaDirection,
  deltaTone,
  deltaToneWord,
} from "@mixto/ui";

const TONE: Readonly<Record<BadgeTone, string>> = {
  neutral: "text-foreground",
  primary: "text-foreground",
  // Una variación a favor o en contra no es un estado: lleva sus propios colores (ADR 0213).
  success: "text-trend-up",
  warning: "text-warning",
  danger: "text-trend-down",
};

/** El trazo de la flecha en una caja de 14: sube, baja o no cambia. */
const ARROW: Readonly<Record<Exclude<DeltaDirection, "missing">, string>> = {
  up: "M7 12V2M3 6l4-4 4 4",
  down: "M7 2v10M3 8l4 4 4-4",
  flat: "M2.5 7h9",
};

export function Delta({
  change,
  text,
  goodWhen,
  labels,
  tones,
  note,
  pending = false,
}: {
  /** La variación como fracción; `null` si no se pudo calcular. Decide la flecha y el color. */
  change: number | null;
  /** La variación ya escrita por la función de formato. */
  text: string;
  goodWhen: DeltaGoodWhen;
  /** La dirección con palabras, en el idioma de la pantalla. */
  labels: Readonly<Record<DeltaDirection, string>>;
  /** El tono con palabras («mejor», «peor»), en el idioma de la pantalla. */
  tones: DeltaToneLabels;
  /** Contra qué se compara, ya escrito («vs 176.940»), o `null`. */
  note: string | null;
  /** El período actual todavía no termina: la variación no dice si es buena o mala. */
  pending?: boolean | undefined;
}) {
  // `change` llega ya redondeado como se escribe (`numbers.ts`): aquí no se vuelve a redondear.
  const direction = deltaDirection(change, null);
  if (direction === "missing") {
    return (
      <span data-direction={direction} className="text-caption text-muted-foreground">
        {labels.missing}
      </span>
    );
  }
  const tone = deltaTone(direction, pending ? "neither" : goodWhen);
  // Qué palabra le toca a cada tono lo decide el sistema de diseño, como en su insignia.
  const word = deltaToneWord(tone);
  return (
    <span className="flex flex-wrap items-center gap-x-2">
      <span
        data-direction={direction}
        data-tone={tone}
        className={`numeric inline-flex items-center gap-1 text-body font-emphasis ${pending ? "text-muted-foreground" : TONE[tone]}`}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 14 14"
          className="size-3 shrink-0 fill-none stroke-current stroke-(length:--mx-stroke-icon)"
        >
          <path d={ARROW[direction]} strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className="sr-only">{labels[direction]} </span>
        {text}
        {word === null ? null : <span className="text-caption font-regular"> {tones[word]}</span>}
      </span>
      {note === null ? null : (
        <span className="numeric min-w-0 break-words text-caption text-muted-foreground">
          {note}
        </span>
      )}
    </span>
  );
}
