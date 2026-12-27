import { headers } from "next/headers";
import type { CompiledTheme } from "@/lib/compiled-theme";
import { NONCE_HEADER } from "@/server/security-headers";
import { ThemeStyleTag } from "./theme-style-tag";

/**
 * Escribe el tema compilado como variables CSS, dentro de la respuesta de la pantalla. Cada
 * pantalla emite uno solo. Lleva el nonce de la política de contenido (ADR 0058): sin él, el
 * navegador no aplica un estilo en línea.
 */
export async function ThemeStyle({ theme }: { theme: CompiledTheme }) {
  const nonce = (await headers()).get(NONCE_HEADER) ?? undefined;
  return <ThemeStyleTag css={theme.css} nonce={nonce} />;
}
