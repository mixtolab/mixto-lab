/**
 * The `cookie` header of a request, built with the cookies the framework has at hand. The framework
 * keeps each value already decoded; here it is encoded again the same as when setting it
 * (`encodeURIComponent`), so that the library reads it as the browser would send it. A cookie
 * without a value is one that was just removed: it does not go.
 */
export function cookieHeader(list: readonly { name: string; value: string }[]): string {
  return list
    .filter((cookie) => cookie.value !== "")
    .map((cookie) => `${cookie.name}=${encodeURIComponent(cookie.value)}`)
    .join("; ");
}
