/**
 * Nombres que suben de carpeta para un servidor que los decodifica, o les quita algo, antes de
 * resolver los puntos. Todo conector que arme una dirección con lo que escribió una persona los
 * rechaza: su prueba recorre esta lista. Un nombre nuevo se suma aquí y vale para
 * todos.
 */
export const CLIMBING_NAMES: readonly string[] = [
  "..%2Fsecreto.csv",
  "%2e%2e%2Fsecreto.csv",
  "%2E%2E%2fsecreto.csv",
  "%252e%252e%252Fsecreto.csv",
  "%%32E%%32E%%32Fsecreto.csv",
  "..%5Csecreto.csv",
  "ventas%2F..%2F..%2Fsecreto.csv",
  "ventas/..%252F..%252Fsecreto.csv",
  "..;v=1/secreto.csv",
  "..%3Bv%2Fsecreto.csv",
  "..%3Fx",
  "..%23x",
  "..%00.csv",
  "..%20%2Fsecreto.csv",
  "..+%2Fsecreto.csv",
  "..%C2%A0%2Fsecreto.csv",
  "..%EF%BB%BF%2Fsecreto.csv",
  "%2%20e%2%20e%2Fsecreto.csv",
  "%2%00e%2%00e%2Fsecreto.csv",
];
