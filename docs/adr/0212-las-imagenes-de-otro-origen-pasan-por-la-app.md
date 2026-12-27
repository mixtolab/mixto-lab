# 0212. Las imágenes de otro origen pasan por la app

Fecha: 2026-11-29. Estado: aceptada, revisada (arreglo otro cambio, ver «Cambios de la segunda
revisión»). Ruta sensible: lleva revisión propia.

Lo pedido: una imagen cuya dirección viene en los datos (una celda de la tabla, una ficha de la
galería) o la escribe el autor en las opciones de un widget (el widget de imagen de la tarea 18)
se ve sin que el navegador llame a ese origen. La política de seguridad de contenidos no cambia:
`img-src 'self' data:`.

## Por qué así

Si el navegador carga la dirección, cada visita le entrega al dueño de esa dirección la IP, la hora
y la página de quien mira: es un píxel de rastreo, y los datos de una fuente no son de fiar. Abrir
`img-src` (a `https:` o a una lista por espacio) deja pasar justo eso. La app trae la imagen por su
servidor y la sirve desde su propio origen: el tercero ve una sola petición de la app, sin
cookies, sin la página de origen y sin la IP de quien mira.

Traer algo por el servidor abre el riesgo contrario: que la app llame, a pedido de quien mira, a
un lugar de su propia red. Por eso la ruta **nunca recibe una dirección**: recibe qué imagen de qué
widget, y la dirección la lee el servidor del documento publicado o del resultado de los datos, con
los permisos de quien mira. Quien mira no puede pedir una dirección que no esté ya en lo que puede
ver.

## La ruta

`GET /api/w/[slug]/pages/[pageId]/images`, con estos parámetros:

| Parámetro   | Qué es                                                                                        |
| ----------- | --------------------------------------------------------------------------------------------- |
| `version`   | La versión publicada que dibuja el visor. Otra: `409` `stale_page_version`, como en datos.    |
| `widget`    | El id del widget en esa versión.                                                              |
| `image`     | El camino de la opción con la imagen, con números en las listas (`image`, `columns.2.image`). |
| `row`       | El número de fila en la forma principal del widget. Solo si la opción nombra un campo.        |
| `variables` | Los valores con que dibuja el visor, en JSON. Se revisan como en la ruta de datos (ADR 0185). |

Es `GET` porque la pide una etiqueta `<img>`, que manda la cookie de sesión del propio origen y
nada más.

**De dónde sale la dirección.**

- El tipo del widget **declara** qué opciones son imágenes: `images` en su versión, una lista de
  caminos como los de `optionLabels` (`image`, `columns.*.image`). La revisión del tipo comprueba
  que cada camino existe. `image` tiene que calzar con uno declarado; si no, `400`
  `unknown_image`. Un texto cualquiera del widget (un título) no se puede pedir como imagen.
- Si el valor en ese camino es una referencia a un campo (`{ kind: "field", field }`), la dirección
  es la celda `row` de esa columna en la forma principal del widget, calculada como la calcula la
  ruta de datos: con los permisos de quien mira, el acceso por fila y columna, y la caché de
  resultados (una imagen de una tabla ya dibujada no vuelve a la fuente). Una columna enmascarada,
  una fila que no existe o una celda que no es texto: `400` `bad_row`.
- Si el valor es un texto, es la dirección que escribió el autor.

**Quién puede.** La misma puerta que la ruta de datos (`openPageData`): la página publicada, que la
persona ve, y el widget que ve con esos valores. Quien no ve la página recibe `404`, igual que si no
existiera. La ruta de datos solo acepta widgets con datos; la de imágenes pide además los que no
tienen (`withoutData`), porque la dirección escrita por el autor está en las opciones (el widget de
imagen no lleva datos). Un widget oculto por una variable sigue sin poder pedirse.

## Qué se trae

- **Solo `https`.** `http` no: la imagen viajaría sin cifrar y cualquiera en el camino podría
  cambiarla, y casi todo sitio público ya sirve `https`. Una dirección con usuario o contraseña, o
  de más de 2048 caracteres, no se trae.
- **Solo el puerto 443, sin excepciones** (`bad_port`), también en cada redirección. El porqué del
  rechazo vuelve a quien mira (`unreachable`, `timeout`, `bad_status`), y la dirección la escribe
  un autor o cualquier fila de una fuente: con otros puertos, la app serviría para tantear qué
  servicios tiene abiertos un servidor público, desde la IP de la instalación. No llegaría a nada
  interno (la puerta revisa el destino igual), pero sería un escáner prestado. Las imágenes públicas
  se sirven en el 443; una que no, no se ve.
- **Una puerta a la red propia, más cerrada que la de los conectores** (ADR 0025): la misma
  revisión de la dirección resuelta, pero las redes privadas, esta máquina y lo compartido
  (`10/8`, `172.16/12`, `192.168/16`, `127/8`, `fc00::/7`, `100.64/10`) se bloquean **siempre**,
  sin importar `CONNECTOR_PRIVATE_NETWORKS`. Esta máquina es también cada dirección de sus
  interfaces, aunque sea pública (`denyThisMachine`). Lo de enlace local y metadatos ya se bloquea siempre. La
  razón: una conexión la configura quien administra, pero una dirección de imagen la escribe
  cualquier fila de cualquier fuente. Se suman `CONNECTOR_BLOCKED_NETWORKS` y los servicios de la
  instalación (ADR 0121). Esto no cambia lo que promete el ADR 0025: es otra llamada a la misma
  puerta, con una regla más estricta.
- **Redirecciones**: a lo más 3, seguidas por la ruta. Cada salto tiene que ser `https` y vuelve a
  pasar por la puerta.
- **Sin nada de quien mira**: la petición lleva solo `accept` y un `user-agent` fijo. Ni cookie, ni
  `authorization`, ni `referer`, ni la IP de quien mira.
- **Solo imágenes de mapa de bits, mirando el contenido**: PNG, JPEG, GIF y WebP, reconocidas por
  sus primeros bytes. La cabecera tiene que decir `image/…` y no SVG, pero lo que manda es el
  contenido: se sirve con el tipo reconocido, nunca con el que dijo el otro servidor.
- **SVG no se acepta**, ni saneado ni pasado a mapa de bits. Un SVG puede llevar código, y servido
  desde el propio origen correría como la app. Sanearlo es una fuente conocida de saltos, y pasarlo
  a mapa de bits pide un motor de dibujo nativo con su propio riesgo. Si hace falta, queda
  pendiente: pasarlo a PNG en un hilo aparte.
- **Topes**: 5 MiB por imagen (se corta al pasar, aunque la cabecera no diga el largo) y 10
  segundos para todo, redirecciones incluidas.
- **Tope de píxeles**: 40 millones (ancho por alto), leídos de la cabecera de la imagen (el IHDR de
  PNG, el SOF de JPEG, el lienzo de GIF agrandado por su primer cuadro, VP8, VP8L o VP8X de WebP)
  antes de guardarla o servirla
  (`too_many_pixels`). Lo que pesa en el navegador de quien mira es la imagen abierta, unos 4 bytes
  por píxel: un PNG de pocos KiB puede abrirse en cientos de MiB y colgar la pestaña. Una imagen
  cuyo tamaño no se puede leer, o que mide cero, no se sirve (`not_an_image`). En un GIF o un PNG
  animado se mide el lienzo, no la suma de los cuadros.

## Qué se guarda y cuánto

- **La copia**, en el almacén de archivos: `image-copies/<espacio>/<sha256 de la dirección>.img` (el almacén pide extensión; el tipo verdadero va en la entrada). **Lo
  que dice de ella** (tipo, tamaño), en la caché compartida, con vencimiento de **1 hora**: pasada
  la hora, la próxima vista la vuelve a traer. La llave lleva el espacio: dos espacios con la misma
  dirección no comparten copia.
- **Un rechazo** (destino prohibido, no es imagen, muy grande, no responde) se recuerda **5
  minutos**, para que una tabla de cien filas rotas no salga cien veces a la red en cada vista.
- **La limpieza**: una tarea cada hora (`image_copy.sweep`, en `appJobsOf`) borra las copias cuya
  entrada en la caché de la instalación ya venció, y los archivos sueltos sin entrada.
- **En el navegador: `cache-control: no-store`**, el de toda respuesta que no es un archivo de la
  construcción. Lo pone `proxy.ts` (`security-headers.ts`), y Next solo agrega una cabecera de la
  ruta si `proxy.ts` no la puso antes. La ruta no escribe `cache-control`: el borrador ponía
  `private, max-age=300` y no llegaba nunca. Medido con el servidor corriendo: el recorrido, sobre
  un armado que todavía tenía esa línea, recibió `no-store` (y lo comprueba desde entonces).
  `no-store` es además lo que esta ruta necesita: la dirección nombra la fila por su número
  (`row=0`), así que con una copia en el navegador, dos personas en el mismo navegador con acceso por
  fila distinto, o un dato que cambió de orden, verían la imagen de otra fila. La copia de la app
  (en el servidor) ya ahorra la red; el navegador vuelve a pedir a la app.
- La respuesta lleva el tipo reconocido (nunca el que dijo el otro servidor),
  `x-content-type-options: nosniff` y la política de toda la app, que pone `proxy.ts` en cada
  respuesta (ADR 0058) y no deja correr código que no sea de la app. Lo que se sirve ya es una
  imagen de mapa de bits revisada por su contenido: no lleva código.
- **Pendiente: cabeceras propias de esta ruta.** Cualquier cabecera que también pone `proxy.ts` se
  pierde si la escribe la ruta: la política (`content-security-policy`) y `cache-control`, hoy.
  - El borrador ponía una política más cerrada solo para esta ruta (`default-src 'none'; sandbox`);
    el recorrido mostró que no llega, porque `proxy.ts` pone la de la app.
  - Ponerla exige que `proxy.ts` sepa de cabeceras por ruta, que es un cambio de esa puerta con su
    propia revisión; no se hizo aquí. Sin ella, la imagen igual no puede correr nada.
  - Cuando se haga, esta ruta tiene que seguir en `no-store` (o algo equivalente), por lo de la
    fila de arriba.
- **Pendiente: volver a codificar la imagen en el servidor.** Hoy un archivo políglota pasa: un PNG
  con HTML detrás se sirve como `image/png`, y `GIF89a=1;alert(1)//` como `image/gif`. Con
  `nosniff`, el tipo reconocido, `cross-origin-resource-policy: same-origin`, `content-disposition:
  inline` y la política de la app, eso no corre como página ni como script: abierto directo, se ve
  como imagen. Volver a codificarla (abrirla y guardarla de nuevo) quitaría lo que va detrás y
  mediría el tamaño de verdad, pero pide un motor de imágenes nativo, con su propio riesgo y su
  propia revisión; no se hizo aquí. El tope de píxeles de arriba cubre lo que más pesa mientras.

## Errores

| Respuesta                          | Cuándo                                                                                                                                                          |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `404` `not_found`                  | La página no existe, no está publicada o quien pide no la ve                                                                                                    |
| `409` `stale_page_version`         | La versión no es la publicada ahora                                                                                                                             |
| `400` `validation_failed`          | Falta un parámetro o no calza (`unknown_widget`, `unknown_image`, `bad_row`, `invalid_variables`…)                                                              |
| `424` `source_error`, con `reason` | Se intentó y no se pudo: `not_https`, `bad_port`, `blocked_destination`, `not_an_image`, `too_large`, `too_many_pixels`, `timeout`, `unreachable`, `bad_status` |
| `429` `rate_limited`               | Demasiadas descargas esperando turno, o esperó más de 15 s (`image_fetches_full`)                                                                               |

Ningún error ni registro escribe la dirección: a lo más el servidor (ADR 0025).

## Lo que cuesta

- Una imagen de la red interna no se ve, aunque la instalación tenga sus bases ahí. Si aparece el
  caso, es un ajuste nuevo de la instalación, no un hueco en esta regla.
- La app gasta red y almacén por cada imagen distinta. El tope de tamaño y la copia lo acotan.
- **Cuántas a la vez** (`image-fetch-slots.ts`). Cada descarga sale a la red hasta 10 s y guarda
  hasta 5 MiB en memoria (dos veces mientras se arma). Sin tope, una fuente con muchas direcciones
  distintas, o muchas filas pedidas en paralelo, lanzaría todas a la vez. Por proceso:
  - Dos pedidos de la misma imagen (mismo espacio y dirección) que llegan a la vez esperan **una
    sola descarga**. El que se suma no ocupa lugar.
  - A lo más **4 descargas por persona y 12 por proceso**. La que no cabe espera en fila, hasta 15
    s; el lugar libre va a la primera de la fila cuya persona tiene lugar, así una persona con la
    fila llena no frena a otra. Con 100 de una persona o 400 en total esperando, o pasados los 15 s,
    la siguiente recibe `429` `rate_limited`, sin salir a la red ni recordarse como rechazo: el
    navegador puede pedirla otra vez.
  - La descarga que ya nadie espera (cada pedido que se va descuenta) se corta, esté en la fila o en
    la red, y ese corte no se recuerda como rechazo de la dirección.
  - Los topes son de cada proceso, en memoria: con varios procesos, cada uno tiene los suyos, y dos
    procesos pueden traer la misma imagen a la vez. Un tope de toda la instalación pediría la base
    o Redis por cada imagen; no hace falta mientras la memoria que se cuida es la de cada proceso.
  - La primera vista de una tabla grande sin copias es más lenta: sus imágenes salen de a 4. La
    segunda, ya copiadas, no pasa por los topes.
- La imagen de una celda pide calcular la forma del widget; casi siempre la da la caché de
  resultados, que la tabla acaba de llenar.

## El recorrido: un origen ajeno en esta máquina, sin abrir la puerta

El recorrido tiene que probar que la imagen se ve y que el navegador no llama a su origen. Para eso
hace falta un servidor de imágenes «de otro origen» que viva en esta máquina, y la puerta de
producción no llega nunca a esta máquina: está bien que no llegue, y no tiene ajuste para hacerlo.

- **El camino fácil, descartado**: un ajuste o una variable que abra `127.0.0.1` a la puerta de
  imágenes «solo para pruebas». Quedaría en el producto: una instalación mal configurada, o una
  variable que se cuela, abriría la red propia a cualquier fila de cualquier fuente.
- **Lo que se hizo**: un arnés de los recorridos, `apps/web/e2e/origen-de-imagenes.ts`, igual que el
  de los conectores de mentira (`conectores-de-prueba.ts`). `serve.ts` lo arma con esbuild y lo
  carga con `--import` antes que la app, solo en la instalación de los recorridos que lo pide
  (`testImageOrigin`). Deja en el proceso la red de imágenes (`__mixtoImageNetwork`) con un único
  destino: `https://imagenes.otro-origen.test` (`.test` no existe fuera de una prueba), que lleva al
  servidor que levanta el recorrido en `FLOWS_IMAGE_ORIGIN_PORT`. Cualquier otro destino se rechaza
  como prohibido. `getImageNetwork` usa la red que encuentra en el proceso, como
  `getConnectorRegistry`; sin el arnés arma la de producción.
- **Más que una pieza del armado de prueba**: el arnés no está en `src/` y ningún armado lo lleva,
  ni el de prueba. La app no trae una segunda salida que se prenda con una variable: lo único que
  hay en producción es la puerta cerrada, y quien pudiera dejar otra red en el proceso ya corre
  código dentro de él.
- **La comprobación**: el arnés lleva la marca `mx-marca-prueba-origen-imagenes`, que empieza como
  la de los widgets de prueba. `scripts/widgets-de-prueba-en-armado.mjs`, que corre sobre el
  armado normal (la CI y la imagen, ADR 0166), falla si la encuentra: si alguien importa el arnés
  desde la app, el armado no pasa. `widgets-de-prueba-en-armado.test.mjs` lee la marca del arnés y
  comprueba que la revisión la encuentra.
- **Lo que el recorrido no prueba**: la puerta de verdad. Esa la prueban `image-fetch.test.ts`, con
  la regla de producción y un resolvedor de mentira, y nada más: el recorrido no puede salir a
  internet.

## La regla de direcciones de los widgets

La regla del ADR 0208 rechaza una dirección armada en un widget (`<img src={x}>`). La de una
imagen sale de `images.src(opción, fila)`, que arma el visor y siempre es del propio origen, así que
la regla la deja pasar, **solo si `images` llega por las props**: `props.images.src(…)` o la prop
desarmada (`({ images })`, `const { images } = props`, también con otro nombre local). Quién es
`images` lo dice el compilador (la declaración de ese nombre), no el texto: una constante o un
parámetro que se llama `images`, o uno que tapa la prop dentro del componente, se rechazan.

Lo que no ve: qué le pasa a una función quien la llama. Una función propia que desarma `images` de
su primer parámetro se toma por un componente. Esta regla es la segunda barrera; la de verdad es la
política de la app, `img-src 'self' data:`, que no deja cargar otro origen aunque un widget se la
salte.

## Rutas sensibles

`apps/web/src/server/image-fetch*.ts` (la puerta a la red y sus topes, `image-fetch-slots.ts`),
`apps/web/src/server/page-images*.ts` (qué dirección puede pedir quien mira),
`scripts/widgets-de-prueba-en-armado.mjs` (deja fuera de un armado la red de prueba),
`apps/web/e2e/origen-de-imagenes.ts` (esa red de prueba, que sí llega a esta máquina) y
`apps/web/e2e/serve.ts` (decide en qué instalación se carga) entran a la lista (fila «Las imágenes
de otro origen»). La ruta ya estaba (`apps/web/src/app/api/w/[slug]/pages/`).

## Cambios de la segunda revisión (26-dic-2026)

Revisión en frío de lo que entró después de la primera (`9094057c..098d3c5c`). Cuatro fallas, cada
una medida antes de arreglarla y con su prueba en `image-fetch.test.ts`:

- **La memoria de una descarga no tenía tope de verdad.** Los 5 MiB se contaban bien, pero cada
  trozo se guardaba tal como llegaba. Con un origen que responde de a un byte, una sola imagen subió
  la memoria del proceso en 1,3 GiB (cuatro a la vez, 2,2 GiB): con los 12 lugares, se cae la app.
  Ahora cada trozo se copia apenas llega a un solo bloque que crece (57 MiB en la misma medida).
- **Un GIF pasaba el tope de píxeles.** Con un lienzo de 1×1 y un primer cuadro de 3000×2000,
  Chromium abre 3000×2000 (y 20000×20000 con 35 bytes). Ahora se cuenta el primer cuadro.
- **Un JPEG pasaba el tope de píxeles.** Un `FF 00` antes del cuadro se leía como un trozo con
  largo y saltaba a un tamaño de mentira escondido en un comentario; el navegador abría 9000×6000.
  Ahora un código que libjpeg no reconoce antes del cuadro deja la imagen sin tamaño.
- **La dirección pública de la propia máquina pasaba.** La regla mira la clase de la dirección, y
  la de una interfaz pública es `public`: un servicio en el 443 de la misma máquina, cerrado desde
  afuera por el cortafuegos, quedaba al alcance de cualquier fila. `createGuardedNetwork` acepta
  `denyThisMachine`, que la puerta de imágenes activa; las conexiones siguen igual (ADR 0025).

Lo que no cubre: otra máquina de la misma red con dirección pública (se cierra con
`CONNECTOR_BLOCKED_NETWORKS`), ni una dirección pública que la nube traduce fuera de la máquina (ahí
el pedido entra por fuera y lo para el cortafuegos como a cualquiera).

## Cómo se prueba

- `image-fetch.test.ts`: cada dirección interna (localhost, `127/8`, `10/8`, `172.16/12`,
  `192.168/16`, `169.254/16`, metadatos, IPv6 internas), un nombre que resuelve a interna, una
  redirección a interna y a `http`, `http`, un tipo que no es imagen, SVG, un contenido que miente
  en su cabecera, una imagen demasiado grande con y sin largo declarado, una que no termina de
  llegar, y que no viaja ninguna cookie ni credencial. Cada puerto que no es el 443 (también en
  una redirección) se rechaza sin salir a la red. El ancho y alto de cada formato (PNG, JPEG base
  y progresivo, GIF, WebP en sus tres formas), una imagen de cada formato que mide de más aunque
  pese pocos bytes, una que mide justo el tope, y una sin tamaño legible o de tamaño cero.
- `image-fetch-slots.test.ts`: dos pedidos iguales esperan una descarga, un rechazo llega a todos,
  los topes por persona y por proceso (y que la fila le da el lugar a otra persona que cabe), la
  fila llena y la espera de más dan `rate_limited`, y la descarga se corta cuando el último que la
  esperaba se va, en la red o en la fila.
- `page-images.test.ts`, con base: quien no ve la página no la pide, una versión vieja recibe el
  `409`, un widget o una opción no declarada se rechazan, la dirección escrita sale también de un
  widget sin datos y no lleva fila, un widget sin datos oculto por una variable no se pide (y con el
  valor que lo muestra, sí), la fila sale del resultado con los permisos de quien mira (una
  columna enmascarada o una fila que el acceso por fila no le da: `bad_row`), la copia se reutiliza,
  es de cada espacio y vence, cinco pedidos iguales a la vez salen una sola vez a la red, una
  descarga que ya nadie espera se corta sin recordarse como rechazo, un rechazo se recuerda y vence, y la limpieza (también como tarea de
  cada hora) borra lo vencido.
- `rules.test.ts` (`widgets-kit`): `images.src` por las props en cada forma pasa; una constante
  `images` local, una que tapa la prop, un parámetro `images` que no es el de las props, uno que el
  archivo no declara y `otro.images.src` se rechazan.
- `imagenes-de-otro-origen.spec.ts`: la foto de cada fila y la marca escrita se ven (`naturalWidth`),
  cada `<img>` apunta a la ruta del propio origen, el navegador no pide nada al origen ajeno (ni por
  su nombre ni por su puerto, mirando cada petición de la página), el origen ajeno recibe un pedido
  por imagen sin cookie, `referer` ni `authorization`, y la respuesta lleva el tipo reconocido,
  `nosniff`, `cache-control: no-store` y la política de la app.
