# 0074. Credenciales en texto libre en el registro

Fecha: 2026-11-20. Estado: aceptada, revisada (ver "Cambios de la revisión", al final). Arreglo (N4, secretos en el registro). Toca una ruta sensible
(`packages/connectors/src/redaction.ts`). Lo marcado como propuesta no estaba pedido.

## Qué pasaba

1. **`scrub` solo reconocía direcciones.** `scrub` (`packages/core/src/log.ts`) tapaba la
   contraseña de una dirección (`esquema://usuario:clave@`) y los parámetros con nombre de secreto
   (`?token=`). `Authorization: Bearer …`, `token=…`, `password: …` y `api_key=…` salían enteros
   en el mensaje y en el texto de un error (hallazgo P2 de Codex en otro cambio). No se encontró una
   ruta del código que escriba esos textos: es defensa en profundidad.
2. **Las dos reglas de dirección retrocedían (encontrado al hacer la prueba de 1 MiB).** Con solo
   64 KiB, `a.a.a.…` tardaba 1,6 s; `????…`, 2,2 s; `?tokentoken…` y `private-private-…`, 0,4 s.
   El tiempo crecía con el cuadrado del largo: con 1 MiB eran minutos, con el proceso detenido.
   Bastaba un mensaje de la fuente con esa forma: `SourceError` lo pasa por `scrub` antes de
   cortarlo a 4000 caracteres.

## Decisión

1. **Pares nombre y valor, desde una lista.** `SECRET_TEXT_KEYS` (`log.ts`) tiene `password`,
   `passwd`, `secret`, `token`, `api_key` y `private_key`, con valor de una palabra, y
   `authorization` y `cookie`, con valor de cabecera. Para sumar un nombre se agrega una línea; la
   forma de buscarlo no cambia.
   - **El nombre.** Cuenta también uno que termina en uno de la lista: `access_token`,
     `refresh_token`, `client_secret`, `db_password`, `Proxy-Authorization`, `Set-Cookie`. Da igual
     mayúsculas o minúsculas, y cada `_` puede ser `-` o faltar: `api_key`, `API-KEY`, `apiKey` y
     `apikey` son el mismo. Un nombre seguido de una letra no cuenta: `tokens`, `token_type`,
     `passwordless` y `cookies` quedan igual.
   - **El separador.** Detrás del nombre puede ir lo que lo cierra si va citado (una comilla, con
     las barras que traiga antes, un `)` o un `]`: así nombra Postgres el valor repetido de una llave única,
     `Key (api_key)=(…)`). Después, `=` o `:`, con espacios de la misma línea alrededor (también
     U+00A0 y tabulaciones). Propuesta:
     también `=>` y `:=`, como escriben un diccionario otros lenguajes (`[password] => …`,
     `"password" => "…"`, `password := "…"`); sin eso, el valor quedaba a la vista.
   - **El valor citado** (`"`, `'` o `` ` ``) llega hasta la comilla que lo cierra: la misma, sin
     barra antes, y que no siga pegada a una letra, un número, un `_` u otra comilla igual (en
     `'it''s'` y `"ab"cd"` la comilla del medio es parte del valor). Si no se cierra, se tapa hasta
     el final del texto. Se tapa lo de adentro y las comillas quedan: `{"token":"[redacted]"}`.
   - **El valor sin comillas** llega hasta el primer espacio, o hasta el final de la línea si es
     de cabecera: `Cookie: a=1; b=2` queda `Cookie: [redacted]`.
   - Lo que ya tapó la regla de los parámetros (el valor empieza con `[redacted]`) no se vuelve a
     tapar: si no, se comería lo que sigue (`?access_token=[redacted]#f` queda así).
2. **La cadena de conexión de Postgres por claves no lleva regla propia.** `host=… password=…
   dbname=…` y `password='… \' …'` son pares de la lista.
3. **Las reglas de dirección, reescritas sin retroceso.** Dan el mismo resultado en todas las
   pruebas que había (`log.test.ts` y `redaction.test.ts`, sin cambiar ninguna). El nombre de un
   parámetro se lee como tirada entera desde el primer `?` o `&` hasta el `=`: contiene a cada
   nombre que empieza más adelante en ella, así que tapa lo mismo que antes (`?pass?y=1` y
   `?a=b?token=c` incluidos) sin volver a leer la tirada desde cada `?`. Una diferencia, en un
   texto que no es una dirección de verdad: ya no se exige un esquema delante de `://`, así que se
   tapa también `1://u:clave@h`.
4. **Ninguna regla lee un tramo más de dos veces, aunque empiece a reconocer algo y no
   termine.** El valor se recorre con expresiones fijas (`\S*`, hasta el fin de línea) o a mano
   (el citado), sin volver atrás. Medido: cada caso de 1 MiB de la prueba, incluidos los de arriba,
   en menos de 35 ms.
5. **El ocultador por valor de los conectores sabe lo que dejan las reglas nuevas.** Un
   `SourceError` pasa por `scrub` al armarse, antes de que `secretRedactor` busque los secretos
   de la conexión por su valor. Si `scrub` tapa solo el principio de un secreto (una clave con un
   espacio detrás de `password=`, o con su propia comilla dentro de un valor citado), el ocultador
   ya no encuentra el valor entero y el resto queda a la vista: con las reglas nuevas y el
   ocultador de antes, 7 de las 16 formas de la prueba cruzada dejaban un trozo. `scrubLeftovers`
   ya le preguntaba a `scrub` qué deja de un secreto, con dos sondas (dirección y parámetro).
   Ahora son siete (`SCRUB_PROBES`): las dos de antes, `token=`, `authorization: ` y una por cada
   comilla (trece desde la revisión, que sumó las comillas con barra). Un resto sin nada del secreto después de la marca no se busca: `'[redacted]` es como
   queda cualquier valor citado, y buscarlo taparía otros.

## Qué cubre

En el mensaje, en cada texto de un campo, y en el mensaje y la traza de un error y de su causa
(también en el mensaje de la fuente de un `SourceError`, que pasa por `scrub`):

- `Authorization: Bearer …`, `Authorization: Basic …`, `Proxy-Authorization: …`, `Cookie: …` y
  `Set-Cookie: …`, también citados (`authorization: 'Bearer …'`).
- `token`, `password`, `passwd`, `secret`, `api_key`, `apikey`, `access_token`, `refresh_token`,
  `client_secret` y `private_key`, con `=` o `:`, con o sin comillas, y dentro de un JSON, también
  de un JSON citado dentro de otro texto (`{\"token\":\"…\"}`).
- La cadena de conexión de Postgres por claves.

## Qué no cubre

- **Dónde termina un valor sin comillas que trae un espacio.** `password: mi clave larga` tapa
  `mi` y deja `clave larga`. Igual con un valor citado que trae su propia comilla, sin barra,
  seguida de un signo (`password="ab", cd"` deja `, cd"`). `scrub` no puede saberlo. Los secretos
  de una conexión los tapa además el ocultador por su valor, con las sondas de arriba; un secreto
  de la app escrito así en un mensaje queda a medias.
- **Un valor en la línea siguiente al nombre** (`token:` y el valor abajo): el espacio después del
  separador no cruza un salto de línea, para no tapar la línea siguiente de un texto cualquiera.
- **Un valor sin separador**, como el de un elemento XML (`<password>…</password>`).
- **Nombres fuera de la lista**, como `pwd`, `credential`, `auth`, `jwt`, `signature` o `key`
  solo; un `Bearer …` sin `Authorization:` delante; una ficha suelta sin nombre. El registro sigue
  tapando esos nombres cuando son el nombre de un campo (`SECRET_KEY`), no en el texto.
- **Un secreto escrito dos veces como JSON** (un JSON citado dentro de otro) que trae `"` o `\`:
  el ocultador de los conectores no busca esa forma. Ya pasaba antes de este cambio; queda
  abierto.

## Lo que tapa de más

- **SQL.** `where token = {{token}}` queda `where token = [redacted]`, y
  `Invalid token: expected 3 parts` queda `Invalid token: [redacted] 3 parts`: `scrub` no sabe que
  ese valor no es un secreto. Se ve en el mensaje de la fuente que recibe quien edita un dataset
  (`SourceError` pasa por `scrub`), en el motivo de una corrida fallida y en el antes y después de
  la auditoría (`redact`). La auditoría solo se muestra (`settings/audit/page.tsx`): nada la usa
  para restaurar ni para comparar, así que no se pierde ni se corrompe un dato.
- **Una cabecera tapa hasta el final de su línea**: `Authorization: Bearer … (status 401)` pierde
  el `(status 401)`.
- **Un valor citado que no se cierra tapa hasta el final del texto.**
- **Un nombre que termina en uno de la lista y no es secreto**: `next_page_token=…`, `csrf_token=…`,
  `max_token: 5`.

## Supuestos y qué pasa si fallan

- **Un secreto no empieza con `[redacted]`.** Si empezara, la regla de pares lo tomaría por ya
  tapado y no lo taparía. Nada produce un texto así salvo `scrub` mismo.
- **`scrub` no se usa para lo que se guarda y se vuelve a usar.** Cambia el texto; está para lo que
  se muestra o se registra. Hoy lo llaman el registro, `redact` (registro, auditoría, motivo de
  una corrida) y `SourceError`. Si algo lo usara sobre un texto que después se ejecuta (una
  consulta guardada), lo dañaría. No hay hoy un caso así; una tarea que lo necesite usa otra cosa.
- **Las sondas de `scrubLeftovers` alcanzan.** Cubren cada forma en que `scrub` corta un valor hoy.
  Si una regla nueva corta de otra manera y nadie suma su sonda, el ocultador de un conector deja
  a la vista el resto de un secreto con ese corte. Lo atrapa la prueba cruzada de
  `redaction.test.ts`, si la regla nueva suma su forma ahí ("Para las tareas que siguen").

## Por qué no se usa el de `core` en los limpiadores de los conectores

`secretRedactor` (`packages/connectors/src/redaction.ts`) y `createScrubber` del conector de
BigQuery buscan secretos conocidos **por su valor**: los de la conexión, la ficha de acceso, el
pedido firmado. `scrub` busca credenciales desconocidas **por su forma**. Son trabajos distintos y
se suman: no hay uno que repita al otro.

## Para las tareas que siguen

- Un nombre nuevo de secreto en un texto: una línea en `SECRET_TEXT_KEYS` (`log.ts`), con su caso
  en `log.test.ts` ("credenciales en texto libre").
- Una regla nueva en `scrub` que corte un valor de otra manera: su sonda en `SCRUB_PROBES`
  (`redaction.ts`) y su forma en la prueba cruzada de `redaction.test.ts` ("lo que el registro deja
  de una clave escrita como nombre y valor"). Con la regla y sin la sonda, esa prueba falla.
- Toda regla nueva lleva su caso de 1 MiB en `log.test.ts` ("scrub con un texto largo"), incluido
  uno que empiece a reconocer algo y no termine.

## Cómo se prueba

- `packages/core/src/log.test.ts`, 166 pruebas nuevas:
  - cada forma pedida, en el mensaje, en un campo, en el mensaje, la traza, los detalles y la
    causa de un error: la línea entera no trae el valor (139 formas);
  - las cuatro del hallazgo con el valor `abc`;
  - lo que queda a la vista en 19 casos exactos, incluidos los de dirección que ya había;
  - 19 textos normales que quedan iguales, y dos casos de lo que tapa de más;
  - pasar dos veces deja lo mismo que pasar una, también con un texto cortado en 4000 con `…`;
  - 22 casos de 1 MiB: 12 sin coincidencias (cuatro de ellos son los que retrocedían y tardaban
    minutos con las reglas de antes), 5 con muchas y 5 que son un solo valor.
  - con el `scrub` de antes fallan 143 de las 144 que no son de 1 MiB (se comprobó); pasa la de
    los textos normales.
- `packages/connectors/src/redaction.test.ts`, 17 pruebas nuevas: 12 claves difíciles (con espacio,
  `&`, `#`, comillas, saltos de línea, barras, signos) escritas de 16 formas, con `scrub` antes del
  ocultador y después, por `SourceError` y por la línea entera del registro de un conector: no
  queda ningún trozo de 8 caracteres. Con las reglas nuevas y el ocultador de antes fallan 7 de
  las 16 formas; con el `scrub` de antes y el ocultador nuevo pasan todas (se comprobó). El JSON
  citado dos veces con una clave que trae `"` o `\` dejaba un trozo también con el código de antes,
  y esa prueba usaba solo las claves que JSON escribe igual. Desde la revisión `scrub` tapa el
  valor entero y la prueba lleva todas las claves (ver "Cambios de la revisión").

## Cambios de la revisión (2026-11-20)

Revisión propia (Fable 5.2, esfuerzo alto). Dos hallazgos graves, arreglados cada uno con una
prueba que falla sin el arreglo. Lo demás que afirma el PR se reprodujo: con el `scrub` de main
fallan 143 de las 144 pruebas que no son de 1 MiB, con las reglas nuevas y el ocultador de main
fallan 7 formas, y ninguna regla crece más que con el largo del texto (44 peores casos propios,
de 64 KiB a 1 MiB).

### 1. Un valor entre comillas con barra se cortaba en el primer espacio

**Qué pasaba.** "Qué cubre" decía que un JSON citado dentro de otro texto (`{\"token\":\"…\"}`)
quedaba tapado. Solo era cierto si el valor no traía espacios: `\"` no contaba como comilla, el
valor se leía como uno sin comillas y terminaba en el primer espacio. De
`{\"private_key\":\"-----BEGIN PRIVATE KEY-----\\nMIIE…` quedaba tapado `\"-----BEGIN` y la llave
entera a la vista; de `{\"token\":\"Bearer abc\"}`, la ficha. Y un JSON citado dos veces
(`\\\"password\\\":…`) no se reconocía: detrás del nombre se aceptaba una sola barra.

**Qué se hizo** (`log.ts`):

- Detrás del nombre, la comilla que lo cierra puede traer cualquier cantidad de barras.
- Un valor que abre con comilla con barra es un valor citado. Las barras de la comilla que abre
  dicen cuántas veces se citó el texto: 1, 3, 7… Con otra cuenta (dos barras, por ejemplo) no es
  una comilla que abre y el valor sigue yendo sin comillas.
- El valor termina en la comilla de su mismo nivel (`closingEscapedQuote`). No se adivina: citar
  un texto dobla sus barras y le suma una a cada comilla, así que antes de la comilla que cierra
  hay esas mismas barras más un múltiplo de `2 × (barras + 1)`, y antes de una comilla que es
  parte del valor, nunca. Si no se cierra, se tapa hasta el final, como con las otras comillas.
- Se tapa lo de adentro y queda lo demás: `{\"token\":\"[redacted]\",\"user\":\"ana\"}`. Antes se
  comía la coma y lo que seguía hasta el primer espacio.
- Un valor mal escrito, que trae adentro una comilla con las mismas barras de la que cierra, se
  trata igual que con las comillas sin barra: pegada a una letra, un número o un `_` es parte del
  valor (`\"ab\"cd\"` se tapa entero); seguida de un signo, lo cierra, y queda lo que sigue
  (`\"ab\",cd\"` deja `,cd\"`). Esto último es menos de lo que tapaba el PR sin revisar cuando el
  resto no traía espacios: tapaba hasta el primer espacio, por accidente, y con él los campos
  vecinos. Es el mismo límite que "Qué no cubre" ya dice de las comillas sin barra.
- Sigue leyendo cada tramo una vez: los casos de 1 MiB nuevos tardan menos de 20 ms.

**En el ocultador** (`redaction.ts`): es una manera nueva de cortar un valor, así que lleva sus
sondas, como pide "Para las tareas que siguen". Seis más: las tres comillas con una barra y con
tres. Importan cuando la clave va escrita con menos barras que las comillas que la rodean (un JSON
armado a mano): `scrub` corta en la `\"` de la clave y el ocultador tiene que reconocer el resto.
La prueba cruzada lleva cuatro formas nuevas y tres claves difíciles más; sin las sondas fallan las
cuatro. Además, la prueba del JSON citado ya no se limita a las claves "que JSON escribe igual":
con nombre delante, `scrub` tapa el valor entero, así que van todas, citadas una, dos y tres veces.

**Supuesto.** No hay sonda para comillas con siete barras o más. Si una clave va escrita con menos
barras que las comillas que la rodean dentro de un JSON citado tres veces, queda un trozo en un
mensaje de error. No pierde ni corrompe datos.

### 2. El principio de un secreto quedaba a la vista si el tope cortaba justo en la marca

**Qué pasaba.** Si el secreto de una conexión trae su propia credencial (una dirección con su
clave, un `host=… password=…`), `scrub` le tapa la clave y deja lo de antes. El ocultador busca
esa forma ya tapada y, en un mensaje cortado a 4000, también su principio. Con las sondas nuevas
esa misma forma aparecía además como "resto", con un `lead` que descontaba todo hasta la marca, y
ese valor pisaba al de la forma. Un mensaje cortado dentro de la marca o justo después dejaba el
principio: `https://robot:[redacted]…`, `host=db.interno.test user=lectora password=[redacted]…`.
Con el ocultador de main no pasaba (se comprobó, también con el `scrub` nuevo): era de este
cambio.

**Qué se hizo.** El `lead` descuenta la marca solo cuando el resto empieza con ella (ahí la marca
sola no dice de quién es). Si antes de la marca va el principio del secreto, ese principio ya lo
delata y no se descuenta nada. Prueba: cuatro secretos, cortados en cada punto de su largo.

### Lo que la revisión comprobó y no cambió

- **Lo que tapa de más no estropea nada guardado que se vuelva a usar.** `scrub` y `redact`
  corren en cuatro lugares: el registro, `SourceError`, el motivo de una corrida (`job_run.error`)
  y el antes y después de la auditoría. Los tres últimos se guardan, tapados para siempre, y solo
  se muestran; es a propósito. Ninguna consulta, versión de dataset ni configuración que después
  se ejecute pasa por ahí. Una precisión: hoy ninguna fila de auditoría guarda SQL (guarda
  nombres, descripciones, notas y configuración legible), así que el caso de `where token =
  {{token}}` se ve en el mensaje de la fuente, no en la auditoría.
- **Un texto normal queda igual**: 50 mensajes comunes de Postgres, de BigQuery y de una API, en
  español e inglés, y trazas con direcciones.
- **Las pruebas que había no cambiaron** lo que esperan.

### Queda abierto (menores, van a issue)

- **Nombres que el registro tapa como campo y no dentro de un texto**: `secret_key`,
  `access_key`, `aws_secret_access_key`, `encryption_key`, `signing_key`, `master_key`,
  `passphrase`, además de los que ya nombra "Qué no cubre". Es una línea por nombre.
- **El separador escrito con `%`** (`password%3Dabc`, `token%3Aabc`), como queda una dirección
  dentro de un parámetro de otra. Igual una dirección con clave escrita con `%`
  (`postgres%3A%2F%2Fu%3Aclave%40h`), que ya pasaba en main.
- **Una llave sin comillas** detrás de `private_key:` o `private_key=`: se tapa `-----BEGIN` y
  queda el resto. Pide una regla por la forma del bloque (`-----BEGIN … PRIVATE KEY-----`).
- **Signos de otro ancho** (`password＝abc`, `password：abc`) y un espacio sin ancho antes del
  separador; una cabecera partida en dos líneas (`Authorization: Bearer` y la ficha abajo).
- **Una ficha en la ruta de una dirección** (`/invite/<ficha>`, también dentro de `?next=`): ninguna
  regla la ve. Hoy la app no registra direcciones.
- **Tapa de más con forma rara**: `password == null` queda `password =[redacted] null`, y en un
  error de consulta a la base `"token" = $1` pierde el `$1`.
- **Al rearmar un error, `scrub` puede comerse el `…` de un mensaje cortado** dentro de un valor
  (`token="abc…` queda `token="[redacted]`): deja de verse que se cortó. No queda nada a la vista.
