/**
 * Llamar a la API del propio espacio desde el navegador. Las pantallas usan las mismas rutas que
 * cualquier otro cliente (el agente incluido): no hay un camino aparte para la interfaz.
 */
import { type ApiProblem, parseApiProblem } from "./connector-form";

export type ApiResult =
  | { ok: true; status: number; body: unknown }
  | { ok: false; aborted: boolean; problem: ApiProblem };

/** Pide a una ruta de la API. Nunca lanza: lo que falle vuelve como un problema que se muestra. */
export async function callApi(
  url: string,
  options: { method: "GET" | "POST" | "PATCH" | "DELETE"; body?: unknown; signal?: AbortSignal },
): Promise<ApiResult> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: options.method,
      ...(options.body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(options.body) }),
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch (error) {
    const aborted = error instanceof DOMException && error.name === "AbortError";
    return { ok: false, aborted, problem: { kind: "other" } };
  }
  let body: unknown = null;
  try {
    const text = await response.text();
    body = text === "" ? null : JSON.parse(text);
  } catch {
    body = null;
  }
  if (response.ok) return { ok: true, status: response.status, body };
  return { ok: false, aborted: false, problem: parseApiProblem(body) };
}
