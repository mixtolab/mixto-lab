"use client";

import { type ChangeEvent, useEffect, useState } from "react";
import { inputClass } from "@/components/forms/field";

/**
 * Un campo que guarda lo que la persona escribe tal cual mientras el valor de fondo (un número,
 * una lista) solo cambia cuando el texto se puede leer. Así escribir `-` o `1.` no borra el campo.
 * Si el valor cambia desde fuera, el texto se pone al día.
 *
 * Si hay algo escrito y no se pudo leer nada de eso (un número con coma decimal, por ejemplo),
 * el campo se marca como inválido: lo escrito no se pierde en silencio.
 */
export function BufferedInput<T>({
  id,
  value,
  parse,
  format,
  onValue,
  multiline = false,
  rows = 3,
  inputMode,
  invalid = false,
}: {
  id: string;
  value: T;
  parse: (text: string) => T;
  format: (value: T) => string;
  onValue: (value: T) => void;
  multiline?: boolean;
  rows?: number;
  inputMode?: "decimal" | "numeric" | "text";
  invalid?: boolean;
}) {
  const [text, setText] = useState(() => format(value));
  // biome-ignore lint/correctness/useExhaustiveDependencies: solo reaccionar a `value`, no a cada tecla
  useEffect(() => {
    if (JSON.stringify(parse(text)) !== JSON.stringify(value)) setText(format(value));
  }, [value]);
  const rejected = invalid || (text.trim() !== "" && format(parse(text)) === "");
  const change = (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setText(event.target.value);
    onValue(parse(event.target.value));
  };
  return multiline ? (
    <textarea
      id={id}
      rows={rows}
      value={text}
      onChange={change}
      aria-invalid={rejected || undefined}
      className={`${inputClass} h-auto py-2 font-mono`}
    />
  ) : (
    <input
      id={id}
      value={text}
      onChange={change}
      inputMode={inputMode}
      aria-invalid={rejected || undefined}
      className={inputClass}
    />
  );
}
