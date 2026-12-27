# 0156. Una ruta no sube de carpeta, tampoco codificada

Fecha: 2026-11-25. Estado: aceptada, revisada. Arreglo (N3). Toca una ruta sensible:
`packages/connector-api/src/`. Precisa la regla del ADR 0036; se apoya en el 0155.

## Contexto

El ADR 0036 promete que una ruta «no sube de carpeta». La comprobación partía la ruta por `/` tal
como estaba escrita y buscaba segmentos `.` o `..` (también `%2e`). Con la dirección
`https://s.example.test/api`, las rutas `/..%2Fadmin` y `/%5C..%5Cadmin` pasaban: para el conector
eran un solo segmento. Un servicio que decodifica antes de resolver los puntos sirve `/admin`, en
el mismo servidor pero por encima de la ruta de la dirección. La causa es que el conector leía la
ruta de una sola manera y el servicio puede leerla de otra.

## Decisión

**Se juzga la ruta como la leería el servicio, decodificada y sin blancos del todo, y se pide la
ruta escrita.** `serviceUrl`:

1. decodifica cada `%XX` y quita cada blanco hasta que no queda ninguno de los dos, así que
   `%252F`, `%25252E`, `%%32F` y `%2%20e` también cuentan. Lo hace en una sola pasada por el
   texto, byte a byte y sin exigir UTF-8 válido: no falla con ningún texto ni necesita un tope de
   pasadas, y es lineal en el largo de la ruta;
2. lo hace de dos formas: con el byte nulo como corte del segmento, y con el byte nulo quitado;
3. parte lo que sale por `/` y por `\`;
4. rechaza la ruta si, en alguna de las dos lecturas, un segmento puede leerse como `.` o `..`.

Un blanco es un espacio o control (salvo el byte nulo), `+` (hay servicios que lo leen como
espacio) o un blanco de Unicode: NBSP, BOM, el espacio ideográfico, NEL y los demás que `\s`
conoce, escritos en UTF-8 (`%C2%A0`, `%EF%BB%BF`) o en un solo byte como en Latin-1 (`%A0`).

Mirar solo el final alcanza para cualquier número de decodificaciones y recortes, en cualquier
orden: los puntos, las barras y los cortes (`;`, `?`, `#`) no son `%`, ni dígitos hexadecimales, ni
blancos, así que lo que ya se ve a medio camino sigue ahí al final; y ni `%` ni un dígito
hexadecimal son blancos, así que quitar un blanco nunca rompe un `%XX` y decodificar nunca rompe
un blanco. Lo que un servicio quita entre una decodificación y otra (`/%2%20e%2%20e/` se lee
`/../` si se decodifica, se quitan los blancos y se decodifica otra vez) ya está quitado aquí.

**Una barra codificada que no puede subir se acepta**, y viaja como se escribió. Hay servicios que
la piden dentro de un identificador (`/archivos/a%2Fb`, o `/proyectos/equipo%2Fherramienta`).
Se descartaron las otras dos salidas:

- rechazar todo `%2F`, `%5C` y `%2E`: dejaría sin leer esos servicios y rompería conexiones y
  cargas guardadas que no suben a ninguna parte;
- aceptar `..` codificado cuando la cuenta de subidas queda dentro de la ruta de la dirección
  (`a%2F..%2Fb`): obliga a suponer cómo cuenta cada servicio los segmentos vacíos. La regla de
  siempre es que una ruta no trae segmentos de puntos, y así queda: tampoco codificados.

**Propuesta (no la pedía el issue).** Un segmento se mira hasta el primer `;`, `?`, `#` o byte
nulo, ya sin blancos. Así se rechazan `/..;/admin` (hay servidores que quitan lo que sigue a `;`
como parámetros del segmento), `/.%09./`, `/..%20/`, `/..+/` y `/..%C2%A0/` (hay lectores que
quitan tabulaciones y servidores que recortan blancos), `/..%00` y `/..%3F`. Es la misma promesa
y no quita ninguna ruta con sentido: solo cae un segmento que, recortado así, es `.` o `..`.
`/cosas;color=rojo`, `/...`, `/.well-known`, `/a+b`, `/a%20b` y `/.%20a` se siguen pidiendo; un
segmento como `+.` o `.%20` ya no.

La regla está en `serviceUrl`, por donde pasan la ruta de prueba y la de cada recurso. No cambia
las direcciones que da el servicio (redirecciones y enlace de la página siguiente): ahí manda el
ADR 0036 (mismo origen).

## Lo que se supone

Cubre un servicio que decodifica `%XX` una o varias veces y que, antes, entre una vez y otra o
después, quita blancos (los de arriba), lee `+` como espacio, quita o corta en el byte nulo, o
corta el segmento en `;`, `?` o `#`, en cualquier orden. Cada una de esas lecturas se probó contra
200 000 rutas al azar: ninguna aceptada sube.

Quedan fuera, cada uno con la misma consecuencia:

- un servicio que acepte UTF-8 alargado (`%C0%AE` como punto, `%C0%AF` como barra; `%C0%A0` como
  blanco tampoco cuenta);
- uno que convierta letras parecidas de Unicode en puntos o barras (`%EF%BC%8E`, el punto de ancho
  completo, o `‥`, dos puntos en un carácter);
- uno que lea `%u002e`;
- uno que quite otros caracteres que no son blancos (`;`, `?` o `#` quitados en vez de cortar).

Con uno así, una ruta escrita a propósito podría subir de carpeta. La petición sigue yendo al mismo
origen, con la credencial de la conexión, y el conector solo pide `GET` y `OPTIONS` (ADR 0036): no
se escribe ni se pierde nada por el conector. Lo que sí podría pasar es que se lea algo del mismo
servidor que está fuera de la ruta de la dirección.

## Lo que ve la persona, y sus límites

No cambia ningún documento guardado ni su versión: la conexión y las opciones de una tabla cargada
quedan como estaban, y se pueden corregir. Si la conexión tiene un secreto, corregir su ruta de
prueba pide escribirlo de nuevo, como cualquier cambio de sus datos legibles.

1. **Guardar hoy no avisa**, ni con `/../admin` ni con `/..%2Fadmin`. Viene de antes: al crear o
   editar solo se valida lo que declaran los campos del manifiesto, y no se llama al conector. La
   ruta mala se guarda, pero la petición nunca sale.
2. **El error sale al probar o al abrir** (la ruta de prueba) y al previsualizar, cargar o
   refrescar (la ruta de un recurso). La app solo recibe la clase del error (`configuration`), así
   que el texto de esa clase, en es y en, nombra ahora la ruta entre las causas posibles
   (`connections.errorClass.configuration` y `resources.errors.source.configuration`). No afirma
   que sea la causa ni dice por qué: es lo más exacto que el contrato de hoy deja decir. El mensaje
   del conector sí dice la razón («The path cannot go up a folder, not even with encoded slashes
   or dots»), pero la interfaz no lo muestra.
3. **Marcar la ruta en su campo al guardar y decir la razón en es y en** son el mismo hueco: el
   conector no puede decirle a la app qué dato está mal ni por qué. Pide cambiar el contrato del
   conector, que aprobó el equipo. Queda en otro cambio.

## Para las tareas que siguen

- **Cambio de contrato, del equipo, para todos los errores de configuración:** un motivo
  traducible en `SourceError`, con su clave es y en, y una forma de que el conector marque un campo
  al guardar (un gancho de validación que devuelva problemas por campo, o un formato declarado en
  el campo, más su código en `FIELD_PROBLEMS`). La app no debe aprender las reglas de un conector.
- Quien arme una ruta del conector a partir de algo escrito pasa por `serviceUrl`.
- Si un conector nuevo pide rutas por HTTP, la comprobación se comparte en vez de copiarse.

## Cambios de la revisión

Revisó: Opus 5.5, esfuerzo alto (2026-11-25, sobre `claude/arreglo-592` en `2ef161e`). Sin
graves. El menor 1 de abajo se arregló en una segunda ronda, por decisión del coordinador: es el
mismo hueco que cierra otro cambio, en la misma regla, y dejaba falsa la frase «mirar solo el final
alcanza».

- **La regla del issue se sostiene.** Con el `settings.ts` de `main`, `settings.test` y
  `connector.test` dan 16 fallas y 135 pasan; con el arreglo pasan todas. Las cuatro mutaciones de
  la bitácora y la de las guardas dan las cifras escritas (1, 2, 7, 3 y 9 de 151). Decodificar
  `%XX` hasta el final es una reescritura sin solapes (`%` no es dígito hexadecimal), así que tiene
  un solo resultado y termina: una ruta de un millón de caracteres (`%25` repetido o `%2` suelto)
  se juzga en unos 100 ms, y el campo tiene tope de largo. Un sondeo de 200 000 rutas al azar
  contra servicios que decodifican de una a tres veces (también `querystring.unescape` seguido de
  `new URL`) no encontró ninguna aceptada que suba, fuera de las de abajo. Lo que `new URL` cambia
  al asignar la ruta solo codifica: no deja un punto ni una barra nuevos.
- **Lo legítimo sigue.** `%20`, `%2C`, `%3A`, `v1.2`, `.github`, `..b`, `b..` y `%3B` se piden.
  Solo cae un segmento que, decodificado y recortado, es `.` o `..`.
- **Lo guardado.** Confirmado en el código: guardar valida solo el manifiesto
  (`connections.ts`, `assertFieldValues`), corregir la ruta de prueba de una conexión con secreto
  lo pide otra vez (`mergeConfig`), un refresco que falla deja la tabla anterior entera
  (`dropEmptyFailure` solo quita una primera carga vacía) y las opciones se corrigen cargando de
  nuevo sobre la misma tabla (`replaces`). No se pierde nada.
- **Arreglado en la revisión: los blancos no se cerraban con la decodificación.** Se quitaban
  después de decodificar del todo, y lo que quedaba no se volvía a decodificar:
  `/%2%20e%2%20e/admin` y `/%2%09e%2%09e/admin` se pedían, y un servicio que decodifica, quita
  blancos (como hace `new URL` con la tabulación) y vuelve a leer `%2e` sirve `/admin`. Tampoco
  contaban `+` como espacio (`/..+/admin`, `/.%2B./admin`) ni los blancos fuera de ASCII
  (`/..%C2%A0/admin`, `/..%EF%BB%BF/admin`), que `trim()` de JavaScript y `strip()` de Python
  quitan. Ahora el mismo recorrido decodifica y quita blancos (`readAsService`), y se lee también
  con el byte nulo quitado (`/%2%00e%2%00e/admin`). `servedBy`, en la prueba, compone también
  «quitar blancos, decodificar, quitar blancos», y `%2` partido por un blanco entra en las formas
  de escribir el punto. Con la regla de `e972ad9`, `settings.test` y `connector.test` dan 8 fallas
  y 153 pasan; con la de `main`, 23 y 138; con el arreglo pasan las 186 del paquete. Mutaciones de
  `settings.ts`, con `vitest run settings.test` y las banderas de la bitácora (71 pruebas):
  - revisar un solo paso por carácter: `for (;;) {` en `readAsService` pasa a ser
    `for (let step = 0; step < 1; step += 1) {`. Fallan 10;
  - no quitar blancos: `if (blank > 0) {` pasa a ser `if (blank < 0) {`. Fallan 11;
  - sin blancos de UTF-8: en `blankAtEnd`, `return 3;` y `return 2;` pasan a ser `return 0;`.
    Fallan 3;
  - sin la lectura que quita el nulo: `[false, true].some` pasa a ser `[false].some`. Falla 1;
  - partir solo por `/`: fallan 2; no cortar el segmento (`const end = -1;`): fallan 7;
  - la de las guardas (rechazar todo `%2F`, `%5C` o `%2E`), con `settings.test connector.test`:
    fallan 9 y pasan 152.

  El sondeo de 200 000 rutas al azar, ahora con blancos de UTF-8 y de Latin-1 en el alfabeto y con
  servicios que decodifican de una a tres veces y quitan blancos, el nulo o recortan con `trim()`
  entre medio: 182 652 aceptadas, ninguna sube, y ninguna que la regla de `e972ad9` rechazaba se
  acepta ahora. De 30 rutas legítimas solo cae `/x/+.`, un segmento que sin el `+` es `.`. Una
  ruta de un millón de caracteres se juzga en menos de medio segundo; el campo admite 1000.
- **Menor, arreglado después** (ver la nota del final; aquí no se arregló, es otro cambio): `connector-remote-file`, enlace a una
  carpeta: el nombre `..%2Fsecreto.csv` pasa `nameParts` (`paths.ts:33` mira los puntos como se
  escribieron) y `link.ts:139` pide `…/..%252Fsecreto.csv`. Un servidor que decodifique dos veces
  sirve un archivo por encima de la carpeta. Leído, no ejecutado. Es la misma clase que otro cambio.
- **Queda como supuesto escrito** (no es falla nueva): lo que lista "Lo que se supone".
- **La compuerta**, corrida por la revisión sobre `2ef161e` contra `main` `ee59fda` con la
  declaración del PR: verde, con las mismas cifras que el PR (6927 pruebas, 0 fallan; 151 en
  archivos nuevos o cambiados, 16 fallan con `main`, 19 pasan también, todas declaradas). Las dos
  declaraciones se sostienen: las 19 son las 18 rutas legítimas de `settings.test.ts` y la guarda
  de `connector.test.ts`, y la mutación de las guardas las pone en rojo.
- **La compuerta de la segunda ronda**, sobre `b0a3f8a` (el arreglo de los blancos, con `main`
  `81a486e` juntado) y la misma declaración: verde. Suben las cifras de los dos archivos tocados: 161
  pruebas, 23 fallan con `main` y 22 pasan también (las 21 rutas legítimas y la guarda), todas
  declaradas.

## Nota del 27-dic-2026: también los nombres del archivo remoto

El [conector de archivo remoto](0108-archivo-remoto-leido-como-un-archivo-subido.md) revisaba los
nombres tal como se escribían: `..%2Fsecreto.csv` se pedía como `..%252Fsecreto.csv`, y un servidor
que decodificara dos veces podía servir un archivo de fuera de la carpeta. La regla de este ADR pasa
a `packages/source-kit/src/climbs.ts` y la usan los dos conectores que arman una dirección con lo
que escribió una persona hacia un servidor que ella elige. Los nombres hostiles viven en una sola
lista (`source-kit/src/testing/climbing-names.ts`) que recorren las pruebas de ambos.

Lo que cambia: un archivo que se llamara de verdad, por ejemplo, `..%2Fventas.csv` ya no se lee;
hay que cambiarle el nombre. Un nombre con `%2F` sin puntos que suban (`a%2Fb.csv`) se sigue
leyendo.
