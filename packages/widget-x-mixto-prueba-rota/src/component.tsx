/**
 * Un widget de prueba que se rompe, siempre de la misma forma según `modo`: prueba que un widget
 * roto no afecta a los demás (ADR 0166).
 *
 * - `dibujo` (de fábrica): lanza al dibujarse.
 * - `espera`: se suspende para siempre (una promesa que nunca se cumple).
 * - `efecto`: lanza en un efecto, después de dibujarse.
 * - `bucle`: cada efecto vuelve a pedir un dibujo, sin fin.
 */
import type { WidgetViewProps } from "@mixto/widgets";
import { type ReactNode, use, useEffect, useState } from "react";

const MARCA = "mx-marca-prueba-rota";

/** Nunca se cumple: quien la usa queda suspendido. */
const never = new Promise<never>(() => {});

function Dibujo(): never {
  throw new Error(`${MARCA}: este widget de prueba lanza al dibujarse`);
}

function Espera(): ReactNode {
  return use(never);
}

function Efecto(): ReactNode {
  useEffect(() => {
    throw new Error(`${MARCA}: este widget de prueba lanza en un efecto`);
  }, []);
  return null;
}

function Bucle(): ReactNode {
  const [, setVueltas] = useState(0);
  useEffect(() => {
    setVueltas((n) => n + 1);
  });
  return null;
}

const modoDe = (options: unknown): unknown =>
  options !== null && typeof options === "object" ? Reflect.get(options, "modo") : undefined;

export default function TestBroken({ options }: WidgetViewProps<ReactNode>): ReactNode {
  const modo = modoDe(options);
  if (modo === "espera") return <Espera />;
  if (modo === "efecto") return <Efecto />;
  if (modo === "bucle") return <Bucle />;
  return <Dibujo />;
}
