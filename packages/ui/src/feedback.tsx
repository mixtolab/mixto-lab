"use client";

import { roundAsWritten } from "@mixto/core/format";
import type { ReactNode } from "react";
import type {
  BadgeTone,
  CardVariant,
  DeltaDirection,
  DeltaGoodWhen,
  NoticeTone,
  SkeletonShape,
} from "./catalog";
import { badgeClass, iconButtonClass } from "./classes";
import { cn } from "./cn";
import { Icon, type IconName } from "./icons";

/** Un porcentaje con `d` decimales es su fracción con `d + 2`. */
const PERCENT_SHIFT = 2;

const notice: Record<NoticeTone, { icon: IconName; border: string; mark: string }> = {
  info: { icon: "info", border: "border-primary", mark: "text-primary" },
  success: { icon: "success", border: "border-success", mark: "text-success" },
  warning: { icon: "alert", border: "border-warning", mark: "text-warning" },
  danger: { icon: "danger", border: "border-danger", mark: "text-danger" },
};

/**
 * Un aviso dentro de la pantalla. `toneLabel` dice el tono con palabras, para quien no ve el color
 * ni el ícono. El de peligro se anuncia como alerta.
 */
export function Notice({
  tone = "info",
  toneLabel,
  title,
  children,
  action,
  dismissLabel,
  onDismiss,
}: {
  tone?: NoticeTone;
  toneLabel: string;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  dismissLabel?: string;
  onDismiss?: () => void;
}) {
  const look = notice[tone];
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={cn(
        "flex w-full items-start gap-3 rounded-theme border bg-surface p-3 text-body text-surface-foreground",
        look.border,
      )}
    >
      <span className={cn("flex h-5 items-center", look.mark)}>
        <Icon name={look.icon} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="font-strong">
          <span className="sr-only">{toneLabel}: </span>
          {title}
        </p>
        {children ? <div className="text-muted-foreground">{children}</div> : null}
        {action ? <div className="mt-1">{action}</div> : null}
      </div>
      {onDismiss && dismissLabel ? (
        <button
          type="button"
          aria-label={dismissLabel}
          onClick={onDismiss}
          className={iconButtonClass("ghost")}
        >
          <Icon name="close" />
        </button>
      ) : null}
    </div>
  );
}

export function Badge({ tone = "neutral", children }: { tone?: BadgeTone; children: ReactNode }) {
  return <span className={badgeClass(tone)}>{children}</span>;
}

/**
 * Hacia dónde va una variación. Sin número (o con uno que no es finito) no hay dirección. Con
 * `decimals` (los decimales con que se escribe su porcentaje) decide con el número como se lee, no
 * con el que dio la cuenta: 0,0004 escrito con un decimal de porcentaje es «0,0 %», sin cambio
 * (`roundAsWritten`, ADR 0184). Sin `decimals` (`null`) el texto trae todos sus decimales y no se
 * redondea.
 */
export function deltaDirection(change: number | null, decimals: number | null): DeltaDirection {
  if (change === null || !Number.isFinite(change)) return "missing";
  const read = decimals === null ? change : roundAsWritten(change, decimals + PERCENT_SHIFT);
  return read > 0 ? "up" : read < 0 ? "down" : "flat";
}

/** Si la variación es buena, mala o ninguna de las dos, según qué es bueno para esa cifra. */
export function deltaTone(direction: DeltaDirection, goodWhen: DeltaGoodWhen): BadgeTone {
  if (goodWhen === "neither" || direction === "flat" || direction === "missing") return "neutral";
  return direction === goodWhen ? "success" : "danger";
}

/** Qué palabra dice el tono de una variación: «mejor» o «peor», en el idioma de la pantalla. */
export interface DeltaToneLabels {
  readonly good: string;
  readonly bad: string;
}

/**
 * La palabra que le toca a un tono, o `null` si no es bueno ni malo. El color no basta para decirlo
 * (quien no distingue colores, un lector de pantalla): la insignia y la variación de los widgets
 * escriben esta palabra a la vista (ADR 0184).
 */
export function deltaToneWord(tone: BadgeTone): keyof DeltaToneLabels | null {
  return tone === "success" ? "good" : tone === "danger" ? "bad" : null;
}

const deltaIcon: Record<DeltaDirection, IconName> = {
  up: "arrowUp",
  down: "arrowDown",
  flat: "minus",
  missing: "minus",
};

/**
 * Insignia de variación. El número llega ya escrito (el formato es de otro lado) en `text`, y
 * `change` y `decimals` deciden la flecha y el color con el porcentaje como se escribe. `labels` dice la dirección con palabras (oculta: la
 * flecha la dice a la vista) y `tones`, a la vista, si es buena o mala (`deltaToneWord`).
 */
export function DeltaBadge({
  change,
  decimals,
  text,
  goodWhen = "up",
  labels,
  tones,
}: {
  change: number | null;
  /** Los decimales con que `text` escribe el porcentaje, o `null` si trae todos los suyos. */
  decimals: number | null;
  text: string;
  goodWhen?: DeltaGoodWhen;
  labels: Record<DeltaDirection, string>;
  tones: DeltaToneLabels;
}) {
  const direction = deltaDirection(change, decimals);
  const tone = deltaTone(direction, goodWhen);
  const word = deltaToneWord(tone);
  return (
    <span data-direction={direction} data-tone={tone} className={cn(badgeClass(tone), "numeric")}>
      <Icon name={deltaIcon[direction]} />
      <span className="sr-only">{labels[direction]} </span>
      {direction === "missing" ? null : text}
      {word === null ? null : <span className="font-regular"> {tones[word]}</span>}
    </span>
  );
}

export function Card({
  variant = "flat",
  title,
  actions,
  children,
}: {
  variant?: CardVariant;
  title?: string;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex w-full min-w-0 flex-col gap-3 rounded-theme border bg-card p-card text-card-foreground",
        variant === "raised" && "shadow-raised",
      )}
    >
      {title || actions ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {title ? <p className="text-body-large font-strong">{title}</p> : <span />}
          {actions}
        </div>
      ) : null}
      {children}
    </div>
  );
}

const shapes: Record<SkeletonShape, string> = {
  line: "h-4 w-full rounded-theme-small",
  block: "h-24 w-full rounded-theme",
  circle: "size-10 rounded-pill",
  // A filter still loading: as tall as the control it stands for (ADR 0296).
  chip: "h-control w-full max-w-48 rounded-theme",
};

/** La silueta de lo que viene. No dice nada: quien la usa anuncia la espera con texto. */
export function Skeleton({
  shape = "line",
  className,
}: {
  shape?: SkeletonShape;
  className?: string;
}) {
  return (
    <span aria-hidden className={cn("block animate-pulse bg-muted", shapes[shape], className)} />
  );
}
