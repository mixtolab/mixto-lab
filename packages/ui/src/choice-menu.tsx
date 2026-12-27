"use client";

/**
 * Elegir una sola cosa de una lista, con el aspecto de la app y no el del navegador: un botón que
 * dice lo elegido y abre un menú. Se recorre con las flechas, se cierra con Escape y devuelve el
 * foco. Sirve donde antes iba un `<select>` en una barra de herramientas.
 */
import * as Radix from "@radix-ui/react-dropdown-menu";
import { chipClass, menuContentClass, menuItemClass } from "./classes";
import { Icon } from "./icons";

export interface Choice {
  readonly value: string;
  readonly label: string;
}

export function ChoiceMenu({
  label,
  value,
  options,
  onChange,
  showLabel = false,
}: {
  /** Qué se elige, ya traducido: va en el nombre del botón. */
  label: string;
  value: string;
  options: readonly Choice[];
  onChange: (value: string) => void;
  /** El botón dice también qué se elige, cuando lo elegido solo no lo cuenta (el orden). */
  showLabel?: boolean;
}) {
  const chosen = options.find((option) => option.value === value);
  const text = chosen?.label ?? label;
  const named = `${label}: ${text}`;
  return (
    <Radix.Root modal={false}>
      <Radix.Trigger aria-label={named} className={chipClass(value !== "")}>
        <span className="min-w-0 truncate">{showLabel ? named : text}</span>
        <Icon name="expand" className="size-4 text-muted-foreground" />
      </Radix.Trigger>
      <Radix.Portal>
        <Radix.Content
          align="start"
          sideOffset={4}
          collisionPadding={8}
          aria-label={label}
          className={`${menuContentClass} max-h-64 overflow-auto`}
        >
          <Radix.RadioGroup value={value} onValueChange={onChange}>
            {options.map((option) => (
              <Radix.RadioItem key={option.value} value={option.value} className={menuItemClass}>
                <span className="inline-flex size-4 shrink-0 items-center justify-center">
                  <Radix.ItemIndicator>
                    <Icon name="check" />
                  </Radix.ItemIndicator>
                </span>
                {option.label}
              </Radix.RadioItem>
            ))}
          </Radix.RadioGroup>
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
}
