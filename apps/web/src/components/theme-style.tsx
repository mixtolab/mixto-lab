import { headers } from "next/headers";
import type { CompiledTheme } from "@/lib/compiled-theme";
import { NONCE_HEADER } from "@/server/security-headers";
import { ThemeStyleTag } from "./theme-style-tag";

/**
 * Writes the compiled theme as CSS variables, inside the screen response. Each screen emits a
 * single one. It carries the nonce of the content policy (ADR 0058): without it, the browser does
 * not apply an inline style.
 */
export async function ThemeStyle({ theme }: { theme: CompiledTheme }) {
  const nonce = (await headers()).get(NONCE_HEADER) ?? undefined;
  return <ThemeStyleTag css={theme.css} nonce={nonce} />;
}
