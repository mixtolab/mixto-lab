"use client";

import { useTranslations } from "next-intl";
import { type ChangeEvent, useEffect, useRef, useState } from "react";
import { inputClass } from "@/components/forms/field";
import { buttonSecondary } from "@/components/state-panel";

/** Cuántas líneas tiene un texto, sin contar el salto con que suele terminar un archivo. */
export function lineCount(text: string): number {
  if (text === "") return 0;
  return text.replace(/(\r\n|\r|\n)$/, "").split(/\r\n|\r|\n/).length;
}

/**
 * Un secreto de varias líneas, como una llave o el archivo de una cuenta de servicio. Un cuadro
 * de texto no se puede tapar como una contraseña, así que de entrada no hay cuadro: el campo dice
 * si hay algo escrito y cuántas líneas tiene, y el valor vive solo en la memoria del formulario,
 * en ningún control de la página. Se carga desde un archivo sin mostrarse, o se escribe en un
 * cuadro que la persona abre a pedido y vuelve a cerrar. Se cierra solo cuando el campo queda
 * deshabilitado: al probar, al guardar o al pedir quitar lo guardado.
 *
 * El `id` lo lleva lo que está a la vista (el aviso o el cuadro), para que la etiqueta del campo
 * lo nombre en los dos casos. Cada botón dice además, para un lector de pantalla, de qué campo es:
 * un conector puede pedir más de un secreto así.
 */
export function SecretArea({
  id,
  label,
  value,
  onChange,
  disabled,
  maxLength,
  describedBy,
  invalid,
}: {
  id: string;
  /** La etiqueta del campo, ya en el idioma de la persona. */
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  /**
   * El largo que acepta el servidor. Un archivo más largo no se carga. Lo escrito a mano no se
   * corta: si pasa el largo, el servidor lo rechaza y el campo lo dice.
   */
  maxLength: number | undefined;
  /** Los ids de la ayuda y del error del campo. */
  describedBy: string | undefined;
  invalid: boolean;
}) {
  const t = useTranslations("connections.form.secretArea");
  const [shown, setShown] = useState(false);
  const [fileProblem, setFileProblem] = useState<"tooLong" | "unreadable" | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);

  // Deshabilitado, se vuelve a ocultar (y sigue oculto cuando se habilita de nuevo).
  if (disabled && shown) setShown(false);

  // Al abrirlo, se escribe directo.
  useEffect(() => {
    if (shown) area.current?.focus();
  }, [shown]);

  const load = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const chosen = input.files?.[0];
    try {
      if (!chosen) return;
      // En el archivo, cada unidad de texto ocupa a lo más 3 bytes: uno más pesado que eso es
      // seguro más largo de lo que se acepta, y no se lee.
      if (maxLength !== undefined && chosen.size > maxLength * 3) {
        setFileProblem("tooLong");
        return;
      }
      const text = await chosen.text();
      if (maxLength !== undefined && text.length > maxLength) {
        setFileProblem("tooLong");
        return;
      }
      setFileProblem(null);
      // Lo cargado desde un archivo no se muestra, aunque el cuadro estuviera abierto: se cierra.
      setShown(false);
      onChange(text);
    } catch {
      setFileProblem("unreadable");
    } finally {
      // La página no se queda con el archivo, y el mismo archivo se puede elegir otra vez.
      input.value = "";
    }
  };

  const lines = lineCount(value);
  return (
    <div className="flex flex-col gap-2">
      {shown ? (
        <textarea
          ref={area}
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          rows={6}
          autoComplete="off"
          spellCheck={false}
          aria-describedby={describedBy}
          aria-invalid={invalid || undefined}
          className={`${inputClass} h-auto py-2 font-mono`}
        />
      ) : (
        <output
          id={id}
          aria-describedby={describedBy}
          className="rounded-theme border border-dashed px-3 py-2 text-body text-muted-foreground"
        >
          {lines === 0 ? t("empty") : t("hidden", { count: lines })}
        </output>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={disabled}
          onClick={() => file.current?.click()}
          className={buttonSecondary}
        >
          {t("load")}
          <span className="sr-only">{` (${label})`}</span>
        </button>
        <button
          type="button"
          disabled={disabled}
          aria-expanded={shown}
          aria-controls={id}
          onClick={() => setShown((now) => !now)}
          className={buttonSecondary}
        >
          {shown ? t("hide") : t("show")}
          <span className="sr-only">{` (${label})`}</span>
        </button>
        {value === "" ? null : (
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              setFileProblem(null);
              onChange("");
            }}
            className={buttonSecondary}
          >
            {t("discard")}
            <span className="sr-only">{` (${label})`}</span>
          </button>
        )}
      </div>
      {/* Sin nombre: si el navegador enviara el formulario por su cuenta, no lo llevaría. */}
      <input ref={file} type="file" hidden onChange={(event) => void load(event)} />
      {fileProblem ? (
        <p role="alert" className="text-caption text-danger">
          {t(fileProblem)}
        </p>
      ) : null}
    </div>
  );
}
