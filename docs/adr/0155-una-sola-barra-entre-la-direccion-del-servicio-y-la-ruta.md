# 0155. Una sola barra entre la dirección del servicio y la ruta

Fecha: 2026-11-25. Estado: aceptada, revisada. Arreglo (N3). Toca una ruta sensible:
`packages/connector-api/src/`.

## Contexto

`serviceUrl` armaba la ruta pegando `base.pathname` y la ruta escrita, que siempre empieza con
`/`. Confiaba en que `serviceAddress` ya le había quitado las barras del final a la base. En una
dirección sin ruta eso no se puede: `URL` guarda `/` como ruta aunque se le asigne una vacía. Con
`https://servicio.example.test` y la ruta `/items` se pedía `//items`, también en la prueba de
conexión.

El issue daba además como ejemplo `https://servicio.example.test/api/` con `/items`. Por los datos
de una conexión eso no pasaba: `serviceAddress` sí dejaba `/api`. Fallaba solo al llamar a
`serviceUrl` con una dirección sin ese recorte, cosa que en `main` nadie hacía.

## Decisión

- **La unión se resuelve donde se une.** `serviceUrl` quita las barras finales de `base.pathname`
  y le suma la ruta. Vale para cualquier `URL` que reciba.
- **`serviceAddress` ya no recorta.** El recorte parecía garantizar una base sin barra final y no
  podía. `ApiSettings.base` es la dirección como la lee `URL`: quien pida una ruta usa
  `serviceUrl`.
- **La ruta queda como se escribió.** `/` sobre `.../api` pide `.../api/`, y `/items/` conserva su
  barra final. Lo que se rechaza no cambia: una ruta que no empieza con una sola barra, con
  parámetros o fragmento, barra invertida, espacios o puntos que suben de carpeta. El origen se
  sigue comprobando.
- **Una `//` dentro de la ruta de la dirección se conserva** (`.../api//v2`, y también
  `https://servicio.example.test//api`). Juntarla pediría otra ruta que la escrita, que es el
  defecto de este arreglo; un segmento vacío es válido en una URL y hay servicios que lo
  distinguen. Rechazarla dejaría sin funcionar conexiones ya guardadas, que se escribieron sin ese
  aviso. No cambia el servidor: se asigna la ruta de una `URL` que ya tiene el suyo, y una prueba
  mira que un segundo servidor nombrado tras la `//` no reciba nada. Las barras del **final** de
  la dirección, sean una o varias, sí se quitan: son la unión.

## Qué cambia en una instalación

Nada que hacer: no cambia ningún documento guardado ni su versión. Una conexión con una dirección
sin ruta empieza a pedir `/ruta` donde pedía `//ruta`. Se supone que ningún servicio responde solo
a `//ruta`. Si alguno lo hiciera, esa conexión daría el error de lo que ese servicio responda a
`/ruta`, y desde la conexión no habría cómo volver a pedir `//ruta` con una dirección sin ruta.
No se pierde ni se escribe ningún dato en la fuente: el conector solo lee.

## Para las tareas que siguen

- Quien arme una dirección a partir de `ApiSettings.base` usa `serviceUrl`; pegar `base.pathname`
  a mano trae de vuelta la doble barra.
- El servicio simulado (`testing/simulated-service.ts`) lee la ruta pedida con
  `new URL(request.url, base)`, así que una ruta que empieza con `//` la toma como otro servidor y
  su registro (`log[].target`) no muestra lo que llegó. Una prueba que mire la ruta exacta con
  `//` al principio no puede usarlo; cambiarlo para que guarde la ruta cruda sería una mejora.

## Cambios de la revisión

Revisó: Opus 5.5, esfuerzo alto (2026-11-25, sobre `claude/arreglo-586` en `49b0fca`). Sin
graves; no cambia el código.

- **No se sale del servicio.** Se comparó la unión de este arreglo con la de `main` para 30
  direcciones del servicio (sin ruta, con barra final, solo barras, `//` al principio o en medio,
  `//otro-servidor`, `%2F`, `%2e%2e`, `..`, barras invertidas, puerto, IPv6, usuario y
  contraseña, `https:` sin barras) y 11 rutas (`/`, `//x`, `%2F%2F`, `%2e%2e`, `..%2F`, `\`,
  `%5C`). En ninguna el servidor de la dirección pedida es otro que el de la dirección del
  servicio. Solo cambian las direcciones que no tienen ruta (o que son solo barras): piden `/ruta`
  donde pedían `//ruta`. Con ruta, todo sale igual que en `main`; lo que la validación rechazaba
  lo sigue rechazando.
- **Las dos decisiones que el issue no pedía se sostienen.** Quitar el recorte de
  `serviceAddress` no cambia nada más: fuera de `serviceUrl`, de `ApiSettings.base` solo se leen
  el origen y el nombre del servidor. Conservar la `//` de adentro es lo que ya hacía `main` (solo
  recortaba el final); lo nuevo es que una dirección que es solo barras queda en la raíz.
- **Las cifras se reproducen.** Con `settings.ts` de `main`, 14 fallan y 102 pasan. La unión
  hecha con `new URL(<ruta de la base sin barras finales> + ruta, base)` y sin la comprobación del
  origen da 4 y 112, con las dos guardas del servidor en rojo. Escrito literal, `new URL(ruta,
  base)` no es esa corrida: una ruta que empieza con `/` se resuelve contra el servidor de la base
  y pierde la ruta de la base. Así fallan 89 y pasan 27, y la guarda de `connector.test.ts` sigue
  en verde (la de `settings.test.ts` da rojo porque cambia la dirección). Juntar las `//` de
  adentro deja 5 en rojo y quitar una sola barra final, 4: las pruebas atajan las dos.
- **La compuerta con la declaración del PR da verde**, con las mismas cifras que el PR: 116 en
  archivos nuevos o cambiados, 14 fallan con `main`, 16 pasan también; las 16 son las de las dos
  declaraciones.
- **Lo guardado.** Una conexión con una dirección sin ruta pide `/ruta` desde ahora, sin
  migración ni aviso. No se guarda ninguna dirección armada: el cambio se ve en la próxima prueba,
  vista previa o carga. Con un servicio que junta las barras, pide lo mismo que antes; con uno que
  no, pide por primera vez lo que se escribió.
- **La condición de terminada no se puede cumplir al pie de la letra** en un caso: «base con ruta
  sin barra final» nunca dio rojo, porque `main` ya lo unía bien, y «base con barra final» solo da
  rojo llamando a `serviceUrl` con la dirección sin recortar. Es un error del diagnóstico del
  issue, no del arreglo; el PR lo dice y las dos pruebas quedan como guardas declaradas.

Dos menores. La razón de la guarda (en la declaración, en la bitácora y en «Rojo sin el arreglo»
de otro cambio) nombraba `new URL(ruta, base)` donde la corrida fue con la ruta ya unida; se corrigió en
la revisión, con la mutación escrita para repetirla en la bitácora. El otro queda para issue: desde
antes de este arreglo, una ruta como `/..%2Fadmin` o `/%5C..%5Cadmin` pasa la validación, y un servicio que
decodifica `%2F` o `%5C` antes de resolver los puntos la lleva por encima de la ruta de la
dirección (sin salir del servidor).

> **Nota (2026-11-25, [ADR 0156](0156-rutas-codificadas-en-el-conector-de-api.md)).** Ese menor
> es otro cambio. Desde él, lo que se rechaza sí cambia: también una ruta que sube con barras o puntos
> codificados.
