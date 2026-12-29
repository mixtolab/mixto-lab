/**
 * A test widget that breaks, always in the same way according to `modo`: it proves that a broken
 * widget does not affect the others (ADR 0166).
 *
 * - `dibujo` (factory): it throws on drawing.
 * - `espera`: it suspends forever (a promise that never resolves).
 * - `efecto`: it throws in an effect, after drawing.
 * - `bucle`: each effect asks for a draw again, without end.
 */
import type { WidgetViewProps } from "@mixto/widgets";
import { type ReactNode, use, useEffect, useState } from "react";

const MARCA = "mx-marca-prueba-rota";

/** It never resolves: whoever uses it is left suspended. */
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
