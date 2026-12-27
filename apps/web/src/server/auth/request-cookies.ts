/**
 * La cabecera `cookie` de una petición, armada con las cookies que el marco tiene a mano. El marco
 * guarda cada valor ya decodificado; aquí se vuelve a codificar igual que al ponerlo
 * (`encodeURIComponent`), para que la librería lo lea tal como lo mandaría el navegador. Una cookie
 * sin valor es una que se acaba de quitar: no va.
 */
export function cookieHeader(list: readonly { name: string; value: string }[]): string {
  return list
    .filter((cookie) => cookie.value !== "")
    .map((cookie) => `${cookie.name}=${encodeURIComponent(cookie.value)}`)
    .join("; ");
}
