"use client";

/**
 * Un selector propio, con el aspecto de la app y no el del navegador (ADR 0292). Se usa igual que
 * un `<select>`: con `<option>` y `<optgroup>` adentro, `value` o `defaultValue`, `name`,
 * `required` y `onChange`. El `<select>` sigue en la página, escondido, y guarda el valor
 * (`native-value.ts`); lo que se ve es un botón con lo elegido que abre una lista.
 *
 * Para quien usa lector de pantalla es un cuadro combinado de solo selección: el botón dice su
 * nombre (el de su `<label>`) y lo elegido, y la lista se recorre con las flechas, Inicio y Fin, o
 * escribiendo la primera letra. Enter o Espacio eligen; Escape cierra y devuelve el foco al botón.
 */
import * as Radix from "@radix-ui/react-popover";
import {
  Children,
  type ComponentProps,
  isValidElement,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { type ControlSize, chipClass, menuContentClass, selectClass } from "./classes";
import { cn } from "./cn";
import { Icon } from "./icons";
import { hiddenNativeClass, popupName, useFocusOnButton, useNativeValue } from "./native-value";

export interface SelectOption {
  readonly value: string;
  readonly label: string;
  readonly disabled: boolean;
  /** La etiqueta de su `<optgroup>`, si va en uno. */
  readonly group: string | null;
}

/** El texto de los hijos de una opción: solo texto y números, como en el navegador. */
function textOf(node: ReactNode): string {
  return Children.toArray(node)
    .map((child) => (typeof child === "string" || typeof child === "number" ? String(child) : ""))
    .join("");
}

interface OptionProps {
  value?: unknown;
  disabled?: boolean;
  children?: ReactNode;
}
interface GroupProps {
  label?: unknown;
  disabled?: boolean;
  children?: ReactNode;
}

/** Las opciones como las leería el navegador de esos mismos hijos. */
export function readSelectOptions(
  children: ReactNode,
  group: GroupProps | null = null,
): SelectOption[] {
  const out: SelectOption[] = [];
  for (const child of Children.toArray(children)) {
    if (!isValidElement(child)) continue;
    if (child.type === "option") {
      const props = child.props as OptionProps;
      const label = textOf(props.children);
      out.push({
        value: props.value === undefined ? label : String(props.value),
        label,
        disabled: props.disabled === true || group?.disabled === true,
        group: group ? String(group.label ?? "") : null,
      });
    } else if (child.type === "optgroup") {
      const props = child.props as GroupProps;
      out.push(...readSelectOptions(props.children, props));
    } else {
      // Un fragmento o un componente propio que envuelve opciones.
      out.push(...readSelectOptions((child.props as { children?: ReactNode }).children, group));
    }
  }
  return out;
}

export type SelectInputProps = Omit<ComponentProps<"select">, "multiple" | "size" | "style"> & {
  /** `small`: el de una barra de herramientas (ADR 0292). */
  size?: ControlSize;
};

export function SelectInput({
  id,
  className,
  children,
  value,
  defaultValue,
  disabled,
  required,
  size = "default",
  title,
  onFocus,
  onBlur,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  "aria-busy": ariaBusy,
  ...native
}: SelectInputProps) {
  const options = useMemo(() => readSelectOptions(children), [children]);
  const ref = useRef<HTMLSelectElement>(null);
  const firstEnabled = options.find((option) => !option.disabled)?.value ?? "";
  const initial = defaultValue === undefined ? firstEnabled : String(defaultValue);
  const [chosen, pick] = useNativeValue(
    ref,
    value === undefined ? undefined : String(value),
    initial,
    options,
  );
  const button = useRef<HTMLButtonElement>(null);
  useFocusOnButton(ref, button);
  const [open, setOpen] = useState(false);
  const [listName, setListName] = useState<string | undefined>(undefined);
  const [active, setActive] = useState(-1);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const optionId = (index: number) => `${listId}-${index}`;
  const current = options.find((option) => option.value === chosen);

  const enabled = options.flatMap((option, index) => (option.disabled ? [] : [index]));
  const openAt = (index: number) => {
    setActive(index);
    setListName(popupName(button.current, ariaLabel));
    setOpen(true);
  };
  const chosenIndex = options.findIndex((option) => option.value === chosen);

  useEffect(() => {
    if (!open || active < 0) return;
    list.current?.querySelector(`#${CSS.escape(optionId(active))}`)?.scrollIntoView({
      block: "nearest",
    });
  });

  const choose = (index: number) => {
    const option = options[index];
    if (!option || option.disabled) return;
    setOpen(false);
    if (option.value !== chosen) pick(option.value);
  };

  const step = (from: number, delta: number) => {
    const at = enabled.indexOf(from);
    if (at < 0) return enabled[delta > 0 ? 0 : enabled.length - 1] ?? -1;
    return enabled[Math.min(Math.max(at + delta, 0), enabled.length - 1)] ?? from;
  };

  const onListKey = (event: KeyboardEvent<HTMLDivElement>) => {
    switch (event.key) {
      case "ArrowDown":
        setActive(step(active, 1));
        break;
      case "ArrowUp":
        setActive(step(active, -1));
        break;
      case "Home":
        setActive(enabled[0] ?? -1);
        break;
      case "End":
        setActive(enabled[enabled.length - 1] ?? -1);
        break;
      case "PageDown":
        setActive(step(active, 10));
        break;
      case "PageUp":
        setActive(step(active, -10));
        break;
      case "Enter":
      case " ":
        choose(active);
        break;
      case "Tab":
        // Tab sale de la lista sin elegir, como en el selector del navegador.
        setOpen(false);
        return;
      default: {
        // Una letra va a la siguiente opción que empieza con ella, dando la vuelta.
        if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) return;
        const letter = event.key.toLocaleLowerCase();
        const after = [...enabled.filter((i) => i > active), ...enabled.filter((i) => i <= active)];
        const match = after.find((i) => options[i]?.label.toLocaleLowerCase().startsWith(letter));
        if (match !== undefined) setActive(match);
        break;
      }
    }
    event.preventDefault();
  };

  let lastGroup: string | null = null;
  return (
    <>
      <select
        {...native}
        ref={ref}
        value={value}
        defaultValue={defaultValue}
        disabled={disabled}
        required={required}
        tabIndex={-1}
        aria-hidden="true"
        className={hiddenNativeClass}
      >
        {children}
      </select>
      <Radix.Root
        open={open}
        onOpenChange={(next) => (next ? openAt(chosenIndex) : setOpen(false))}
      >
        <Radix.Trigger asChild>
          <button
            ref={button}
            type="button"
            id={id}
            role="combobox"
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            aria-label={ariaLabel}
            aria-labelledby={ariaLabelledBy}
            aria-describedby={ariaDescribedBy}
            aria-invalid={ariaInvalid}
            aria-busy={ariaBusy}
            aria-required={required || undefined}
            title={title}
            disabled={disabled}
            onFocus={onFocus as ComponentProps<"button">["onFocus"]}
            onBlur={onBlur as ComponentProps<"button">["onBlur"]}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                openAt(chosenIndex >= 0 ? chosenIndex : (enabled[0] ?? -1));
              }
            }}
            data-placeholder={chosen === "" ? true : undefined}
            className={cn(
              size === "small" ? cn(chipClass(false), "justify-between") : selectClass,
              className,
            )}
          >
            <span className="min-w-0 truncate">{current?.label ?? ""}</span>
            <Icon name="expand" className="size-4 shrink-0 text-muted-foreground" />
          </button>
        </Radix.Trigger>
        <Radix.Portal>
          <Radix.Content
            align="start"
            sideOffset={4}
            collisionPadding={8}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              list.current?.focus();
            }}
            className={cn(menuContentClass, "min-w-(--radix-popover-trigger-width)")}
          >
            <div
              ref={list}
              id={listId}
              role="listbox"
              tabIndex={-1}
              aria-labelledby={ariaLabelledBy}
              aria-label={ariaLabelledBy ? undefined : listName}
              aria-activedescendant={active >= 0 ? optionId(active) : undefined}
              onKeyDown={onListKey}
              className="max-h-64 overflow-auto outline-none"
            >
              {options.map((option, index) => {
                const heading =
                  option.group !== null && option.group !== lastGroup ? option.group : null;
                lastGroup = option.group;
                const selected = option.value === chosen;
                return (
                  // biome-ignore lint/suspicious/noArrayIndexKey: dos opciones pueden tener el mismo valor, y el lugar no cambia mientras se ve la lista
                  <div key={`${option.value}-${index}`}>
                    {heading === null ? null : (
                      <p className="m-0 px-2 py-1.5 text-caption font-emphasis text-muted-foreground">
                        {heading}
                      </p>
                    )}
                    {/* biome-ignore lint/a11y/useFocusableInteractive: el foco queda en la lista, que señala la opción con aria-activedescendant */}
                    {/* biome-ignore lint/a11y/useKeyWithClickEvents: la lista atiende el teclado */}
                    <div
                      id={optionId(index)}
                      role="option"
                      aria-selected={selected}
                      aria-disabled={option.disabled || undefined}
                      data-active={index === active || undefined}
                      onClick={() => choose(index)}
                      onPointerMove={() => {
                        if (!option.disabled && index !== active) setActive(index);
                      }}
                      className="flex min-h-control cursor-pointer select-none items-center gap-2 rounded-theme px-2 text-body aria-disabled:cursor-not-allowed aria-disabled:opacity-50 data-[active=true]:bg-accent data-[active=true]:text-accent-foreground aria-selected:font-emphasis"
                    >
                      <span className="inline-flex size-4 shrink-0 items-center justify-center">
                        {selected ? <Icon name="check" /> : null}
                      </span>
                      <span className="min-w-0 break-words">{option.label}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </Radix.Content>
        </Radix.Portal>
      </Radix.Root>
    </>
  );
}
