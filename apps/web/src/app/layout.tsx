import type { Metadata } from "next";
import localFont from "next/font/local";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { BrowserSetup } from "@/components/browser-setup";
import { currentMode } from "@/server/preferences";
import "./globals.css";

/**
 * The factory fonts, served from the app (ADR 0144 and 0222). They are not applied here: which font
 * is used is said by the saved theme, which names them as `Geist` and `GeistMono`. Next takes the
 * family name from the constant name, so they are not changed without changing the factory theme
 * (`src/factory-font.test.ts` and the `e2e/letra.spec.ts` walkthrough compare them).
 *
 * `optional`: the text never jumps from one font to another. If the file, which is preloaded, does
 * not arrive in time, that document stays with the fallback font; the next one already has it.
 */
const Geist = localFont({
  src: "../fonts/geist/geist-variable.woff2",
  weight: "100 900",
  display: "optional",
  variable: "--font-factory",
  adjustFontFallback: false,
});

/** That of code and queries: it is not preloaded, it is only requested where used. */
const GeistMono = localFont({
  src: "../fonts/geist/geist-mono-variable.woff2",
  weight: "100 900",
  display: "swap",
  variable: "--font-factory-mono",
  adjustFontFallback: false,
  preload: false,
});

/** Tinta's: a theme of versions 1 or 2 that changed something keeps it (ADR 0213). */
const Outfit = localFont({
  src: "../fonts/outfit/outfit-variable.woff2",
  weight: "100 900",
  display: "optional",
  variable: "--font-tinta",
  adjustFontFallback: false,
  // Only the themes that name it ask for it: preloading it would make everyone download it.
  preload: false,
});

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("app");
  return { title: t("name") };
}

/**
 * App root: language and color mode of the person. The theme (the colors) is set by each group of
 * screens, because it depends on the workspace.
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
