/** Junta clases, sin las vacías. No resuelve conflictos: cada componente arma las suyas enteras. */
export function cn(...parts: readonly (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}
