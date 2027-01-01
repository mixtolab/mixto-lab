/**
 * The browser and the system a session was opened with, in names a person recognizes, from what the
 * browser says about itself. It is only to recognize one's own sessions: anybody can send any text
 * here, so nothing is decided with it, and what is not recognized is shown as it came.
 */
export interface BrowserName {
  /** Null: an app that shows web pages and does not say which one it is. */
  browser: string | null;
  system: string | null;
  handheld: boolean;
}

/** From the most particular to the most general: almost all of them also say they are Safari. */
const BROWSERS: readonly (readonly [RegExp, string])[] = [
  [/\bEdg(?:e|A|iOS)?\//, "Edge"],
  [/\b(?:OPR|OPT|Opera)\//, "Opera"],
  [/\bSamsungBrowser\//, "Samsung Internet"],
  [/\bVivaldi\//, "Vivaldi"],
  [/\b(?:Firefox|FxiOS)\//, "Firefox"],
  [/\b(?:Chrome|CriOS|Chromium)\//, "Chrome"],
  [/\bVersion\/[\d.]+.*\bSafari\//, "Safari"],
];

const SYSTEMS: readonly (readonly [RegExp, string, boolean])[] = [
  [/\biPhone\b/, "iPhone", true],
  [/\biPad\b/, "iPad", true],
  [/\bAndroid\b/, "Android", true],
  [/\bWindows\b/, "Windows", false],
  [/\bCrOS\b/, "ChromeOS", false],
  [/\bMac OS X\b|\bMacintosh\b/, "Mac", false],
  [/\bLinux\b|\bX11\b/, "Linux", false],
];

/** Null if it is not recognized: then it is better to show what it said. */
export function browserName(userAgent: string): BrowserName | null {
  const browser = BROWSERS.find(([pattern]) => pattern.test(userAgent))?.[1] ?? null;
  const system = SYSTEMS.find(([pattern]) => pattern.test(userAgent));
  if (browser === null && !(system && /\bAppleWebKit\//.test(userAgent))) return null;
  return { browser, system: system?.[1] ?? null, handheld: system?.[2] ?? false };
}
