# 0262. La puerta de los agentes: un servidor MCP por HTTP

Fecha: 27-dic-2026. Estado: vigente. Tarea 3 de F2b. Toca rutas sensibles (`packages/tools/src/`,
`apps/web/src/server/auth/`) y suma a la lista `server/agent-door/`, `server/agent-tools/` y
`app/api/mcp/`. No suma migraciones. Lo marcado como propuesta no lo pedía el plan.

## Contexto

El plan pide que la app exponga un punto de acceso por HTTP en su propia dirección, que el agente de
la persona se conecte con su llave, liste las herramientas y llame a una. Tiene que funcionar en
modo servidor y en serverless, sin código para ningún proveedor, y sin que ningún archivo del
servidor nombre una herramienta.

## Decisión

**1. `POST /api/mcp`, con el SDK oficial del protocolo.** La app usa
`@modelcontextprotocol/server` 2.6.0 y las pruebas, el cliente de referencia
`@modelcontextprotocol/client` 2.6.0 (los dos Apache 2.0, versión fija). Es una dependencia que el
plan no nombraba: escribir el protocolo a mano es reimplementar dos épocas suyas. El SDK atiende la
revisión 2026-07-28, sin sesiones, y las de 2025, con el saludo `initialize`.

**2. Cada petición se atiende sola.** No hay sesión de protocolo ni memoria entre peticiones, así
que sirve con varias instancias y en serverless. No se abren conexiones que duren
(`subscriptions/listen` se rechaza) y la lista de herramientas va con `ttlMs: 0` y privada.

**3. El orden: origen, llave, cuerpo, protocolo.** Una petición de navegador desde otro sitio se
rechaza. La llave viaja solo en `Authorization: Bearer`; la cookie de sesión no se mira. Sin llave,
o con una mal escrita, desconocida, vencida o revocada, la respuesta es el mismo 401. El cuerpo se
lee después, hasta 4 MB. Los lotes (varios mensajes en una petición) no se aceptan.

**4. Quién llama se lee de nuevo en cada paso.** La puerta lee la llave al entrar la petición y
`runTool` la vuelve a leer al ejecutar (ADR 0259). La lista sale de `registry.offered`, que ya pide
`agent.use`, el ámbito y los permisos de la persona. Los títulos van en el idioma de la persona, el
de su espacio o el que pida el agente.

**5. Lo que recibe el agente.** Los esquemas van tal cual, con su `$schema`. El resultado es el texto
que `runTool` midió, y el mismo objeto como `structuredContent`; con `ok: false` lleva `isError`. Lo
que se dibuja en la app (`screen`) no sale por la puerta, así que no necesita un tope propio aquí.
Una falla de la app responde "Internal error", sin su mensaje.

**6. Límites, con lo que ya existe (`auth_throttle`).**

- Llaves que no valen: 100 cada 15 minutos por dirección, solo si la instalación dijo de qué
  cabecera sale (ADR 0133). La llave se busca primero: la que vale entra y no se cuenta, así que
  quien comparte dirección con otros (los agentes alojados salen por las de su proveedor) no los
  deja fuera, y muchas peticiones buenas a la vez no se frenan. La que no vale se cuenta y, pasado
  el tope, recibe 429 en vez de 401.
- Llamadas: por llave y herramienta, con el `perMinute` que declara cada una; 10 por minuto para un
  nombre que no existe.

**7. Lo que queda anotado.** Hasta la tarea 12, cada llamada deja dos líneas en el registro técnico
(comienzo y final), sin la entrada ni valores; la huella de la entrada es un HMAC con una llave derivada de `AUTH_SECRET`
(`docs/seguridad/inventario-de-llaves.md`).
Las llaves que no valen, los límites y los permisos que se le niegan a una llamada
(`authz.denied`, con `via: "agent"`) van al registro de seguridad, con tope de líneas.

**8. Agregar una herramienta es crear su carpeta.** `server/agent-tools/<nombre>/index.ts` exporta
`tool`, y el guion que ya junta conectores y widgets arma `agent-tools-generated/server.ts`. Una
carpeta sin `index.ts`, o una herramienta que no se llama como su carpeta, rompe el armado o el
arranque del registro. Todavía no hay ninguna.

**9. Nadie más ejecuta una herramienta.** El ADR 0258 pedía una regla en `scripts/`. Son dos cosas:
lo que entrega el registro (`get`) ya no trae `run`, así que fuera de `packages/tools` no se llama
por accidente (la marca con que `runTool` llega a él es `Symbol.for`: quien la escriba a propósito
llega); y `scripts/check-deps.mjs` (en `pnpm lint`) solo deja que importen la carpeta de una
herramienta ella misma y el registro generado, y el registro generado solo
`server/agent-door/registry.ts`. El registro global (`__mixtoToolRegistry`) que ese archivo arma lo
escriben, además de él, solo los recorridos.

## Lo que se supone

- **Nadie puede crear una llave desde la app todavía.** Por eso la puerta, que el plan quiere apagada
  en una instalación nueva, hoy no deja entrar a nadie aunque no tenga interruptor. **La tarea 12
  tiene que traer el interruptor, apagado de fábrica, antes o junto con la pantalla de llaves (13).**
  Si la pantalla entrara antes, una instalación quedaría con la puerta abierta sin que un
  administrador la encendiera.
- **Sin `CLIENT_IP_HEADER` no hay límite de intentos.** Una llave son 32 bytes al azar: no se
  adivina. Lo que se pierde es el freno a quien carga la base y el registro, que sigue acotado. Por
  lo mismo, el límite no protege las llaves: acota el ruido.
- El límite por minuto es por llave y no por persona: quien tiene varias llaves tiene un cupo por
  cada una.

**Propuestas** (números que el plan no pedía): 100 llaves que no valen cada 15 minutos, 10 llamadas
por minuto para un nombre que no existe y 4 MB de cuerpo. Van fijos en `server/auth/policy.ts` y
`door.ts`; si una instalación necesita otros, que la tarea 12 los haga ajustes, como los de la
entrada con proveedor.

## Lo que quedó fuera

Inicio de sesión estándar (tarea 4), herramientas reales (5 a 9), recursos y plantillas (11), tabla
de llamadas, topes por día e interruptor (12) y pantallas (13). Listar herramientas no tiene límite
propio (propuesta: que lo ponga la tarea 12).

## Para las tareas que siguen

- **Tareas 5 a 9.** Cada herramienta, en su carpeta de `server/agent-tools/`, con
  `defineTool<AgentToolServices>()`. Reciben la base y el registro en `services`; si necesitan otra
  cosa, se suma a `AgentToolServices` y a `host.ts`.
- **Qué carpeta es una herramienta.** La que tiene `index.ts`. Una con código y sin `index.ts` es un
  error; una sin nada del producto (vacía, o solo con pruebas y sus apoyos) se salta. La compuerta
  (ADR 0119) corre las pruebas de un PR contra el código de main, y ahí una herramienta nueva es
  solo su lado de las pruebas. El guion usa la lista de ese lado que usa la compuerta.
- **Tarea 4.** La puerta pide `WWW-Authenticate: Bearer`; el inicio de sesión cambia esa cabecera y
  `readAgentCaller`, no el resto.
- **Tarea 12.** `journal` de `host.ts` pasa a escribir en su tabla; `limited` cuenta ahí.
