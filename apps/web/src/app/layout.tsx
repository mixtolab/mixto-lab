import type { Metadata } from "next";
import localFont from "next/font/local";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { BrowserSetup } from "@/components/browser-setup";
import { currentMode } from "@/server/preferences";
import "./globals.css";

/**
 * Las letras de fábrica, servidas desde la app (ADR 0144 y 0222). No se aplican aquí: qué letra se
 * usa lo dice el tema guardado, que las nombra como `Geist` y `GeistMono`. Next toma el nombre de
 * familia del nombre de la constante, así que no se cambian sin cambiar el tema de fábrica (lo
 * comparan `src/factory-font.test.ts` y el recorrido `e2e/letra.spec.ts`).
 *
 * `optional`: el texto nunca salta de una letra a otra. Si el archivo, que va precargado, no
 * llega a tiempo, ese documento se queda con la letra de respaldo; el siguiente ya lo tiene.
 */
const Geist = localFont({
  src: "../fonts/geist/geist-variable.woff2",
  weight: "100 900",
  display: "optional",
  variable: "--font-factory",
  adjustFontFallback: false,
});

/** La de código y consultas: no se precarga, solo se pide donde se usa. */
const GeistMono = localFont({
  src: "../fonts/geist/geist-mono-variable.woff2",
  weight: "100 900",
  display: "swap",
  variable: "--font-factory-mono",
  adjustFontFallback: false,
  preload: false,
});

/** La de Tinta: un tema de las versiones 1 o 2 que cambió algo la conserva (ADR 0213). */
const Outfit = localFont({
  src: "../fonts/outfit/outfit-variable.woff2",
  weight: "100 900",
  display: "optional",
  variable: "--font-tinta",
  adjustFontFallback: false,
  // Solo la piden los temas que la nombran: precargarla la haría bajar a todos.
  preload: false,
});

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("app");
  return { title: t("name") };
}

/**
 * Raíz de la app: idioma y modo de color de la persona. El tema (los colores) lo pone cada
 * grupo de pantallas, porque depende del espacio de trabajo.
 */
export default async function RootLayout({ children }: { children: ReactNode }) {
  const [locale, mode] = await Promise.all([getLocale(), currentMode()]);
  return (
    <html lang={locale} data-mode={mode}>
      <body
        className={`${Geist.variable} ${GeistMono.variable} ${Outfit.variable} min-h-dvh antialiased`}
      >
        <BrowserSetup />
        <NextIntlClientProvider>{children}</NextIntlClientProvider>
      </body>
    </html>
  );
}
