/**
 * El costo con que la app transforma una contraseña (ADR 0096). Vive aparte de `password-hash.ts`,
 * sin importar nada, para que lo lea el vigía del costo real de las pruebas (ADR 0207) sin cargar
 * `password-hash.ts`: un módulo que carga el arranque de las pruebas queda guardado y el `vi.mock`
 * del costo chico ya no lo reemplazaría.
 */

/** Parámetros de scrypt. `ln` es el logaritmo en base 2 de N. */
export interface ScryptCost {
  ln: number;
  r: number;
  p: number;
}

/** El costo con que nace toda contraseña nueva. Subirlo no exige migrar (ver `password-hash.ts`). */
export const SCRYPT_COST: ScryptCost = { ln: 17, r: 8, p: 1 };

/** El trabajo de scrypt crece con N·r·p (y su memoria, 128·r·N bytes, con N·r). */
export const scryptWork = (cost: ScryptCost): number => 2 ** cost.ln * cost.r * cost.p;
