/**
 * Clases de los campos y botones de las pantallas. Salen de las piezas base de `@mixto/ui`
 * (ADR 0161): aquí solo quedan los nombres que las pantallas ya usaban. No viven en `field.tsx`
 * (un componente de cliente) porque lo que un archivo de cliente exporta no se puede leer desde el
 * servidor.
 */
import { buttonClass } from "@mixto/ui";

export { inputClass } from "@mixto/ui";
export const buttonPrimary = buttonClass("primary");
export const buttonSecondary = buttonClass("secondary");
export const buttonDanger = buttonClass("danger");
