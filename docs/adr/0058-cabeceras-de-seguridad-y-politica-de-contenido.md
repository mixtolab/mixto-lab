# 0058. Cabeceras de seguridad y política de contenido

Fecha: 2026-11-19. Estado: aceptada, revisada. Arreglo (S2: CN-01, más SR-02,
SR-05 y CN-02 del comentario del issue). Toca rutas sensibles: `apps/web/src/proxy.ts` y
`apps/web/src/server/auth/` (`auth.ts`, `actions.ts`, `paths.ts`, `instance.ts`, `oidc-http.ts` y
la prueba `auth.test.ts`). Lo marcado como propuesta no estaba pedido. Lo que cambió la revisión
está al final, en "Cambios de la revisión".

## Qué cambia de ADR anteriores

Del [ADR 0007](0007-autenticacion.md), que sigue vigente en lo demás:

- salir era `signOutAction` y ahora es una ruta;
- por https, la cookie de sesión llevaba el `__Secure-` de la librería y ahora lleva `__Host-`.

Del [ADR 0015](0015-entrada-con-proveedor-oidc.md), que sigue vigente en lo demás: empezar la
entrada con el proveedor era `startOidcSignInAction` y ahora es una ruta (revisión).

## Qué faltaba

La app no mandaba cabeceras de seguridad. No tenía política de contenido. La página con el token
de una invitación mandaba su dirección a otros sitios y se podía indexar. Las páginas con sesión
se podían guardar en caché. Salir no limpiaba el navegador. Por https, las cookies de preferencia
iban sin `Secure` y la de sesión sin `__Host-`.

## Decisión

### Dónde se ponen

Las pone `apps/web/src/proxy.ts`, el paso previo de Next, que corre en **toda** petición
(`matcher: "/:path*"`): páginas, rutas de API, archivos de la construcción (`/_next/static/…`),
páginas que no existen y las respuestas que el propio paso previo rechaza. Lo que va en cada
respuesta lo arma `apps/web/src/server/security-headers.ts`, que no depende del marco y se prueba
directo.

No van en `next.config` porque:

- el nonce cambia en cada petición;
- y si la app va por https se sabe al arrancar, por `APP_URL`, no al construir. La misma
  construcción sirve una instalación por http y otra por https.

Es igual en los dos modos: en los dos, el cifrado lo pone lo que está delante (Caddy o la
plataforma), y la app sabe que va por https por su `APP_URL`. Caddy no agrega ninguna de estas
cabeceras, así que no contradice a la app.

### Las cabeceras

| Cabecera                    | Valor                                 | Cuándo                                           |
| --------------------------- | ------------------------------------- | ------------------------------------------------ |
| `Content-Security-Policy`   | la política de abajo                  | siempre                                          |
| `X-Content-Type-Options`    | `nosniff`                             | siempre                                          |
| `Referrer-Policy`           | `same-origin`                         | siempre, salvo en las rutas con token            |
| `Referrer-Policy`           | `no-referrer`                         | `/invite/<token>` y `/reset-password/<token>`    |
| `X-Robots-Tag`              | `noindex, nofollow`                   | en esas mismas rutas                             |
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` | solo si `APP_URL` es https                       |
| `Cache-Control`             | `no-store`                            | todo, salvo los archivos de `/_next/static/`     |
| `Clear-Site-Data`           | `"cache", "storage"`                  | la respuesta de salir                            |
| `Refresh`                   | `0;url=<pantalla del proveedor>`      | la respuesta de empezar la entrada con proveedor |

- **`same-origin` y no `no-referrer` para toda la app.** Con `no-referrer`, un formulario mandado
  sin JavaScript sale con `Origin: null`. La guarda del paso previo (`isCrossSiteWrite`) y la del
  marco lo rechazan como si viniera de otro sitio. Con `same-origin`, afuera no sale nada: ni la
  ruta (que dice qué espacio y qué dataset se mira) ni el origen.
- **Las rutas con token** (`isTokenPath`, en `auth/paths.ts`) llevan además la etiqueta
  `<meta name="referrer">` y la de `robots` en su página. La de reset ya la tenía. Por eso esas
  dos páginas solo se pueden mandar con JavaScript: sin él, el formulario sale con `Origin: null`.
  Ya pasaba en main con la de reset.
- **HSTS** no lleva `preload`: entrar a la lista de los navegadores no tiene vuelta, y lo decide
  quien opera el dominio. `includeSubDomains` cubre solo los subdominios del nombre de la app
  (`*.bi.ejemplo.test`), no los del dominio de arriba.
- **Los archivos de la construcción** conservan su propia caché (`public, max-age=31536000,
  immutable`). Llevan la política sin nonce (`script-src 'self'`), `nosniff` y, con https, HSTS.
- En la página de "no encontrado", el marco pone su propio `Cache-Control`
  (`private, no-cache, no-store, …`), que también lleva `no-store`.

### La política de contenido

Con nonce (todo lo que no es un archivo estático):

```
default-src 'self';
script-src 'self' 'nonce-<16 bytes al azar>' 'strict-dynamic' 'report-sample';
style-src 'self' 'nonce-<el mismo>' 'report-sample';
img-src 'self' data:;
font-src 'self';
connect-src 'self';
object-src 'none';
base-uri 'none';
form-action 'self';
frame-ancestors 'none';
upgrade-insecure-requests        (solo con https)
```

- **Sin `'unsafe-inline'` ni `'unsafe-eval'`.** Solo corren los scripts que llevan el nonce de la
  respuesta y lo que esos scripts carguen (`'strict-dynamic'`). `'self'` queda para navegadores
  que no entienden `'strict-dynamic'`; los que sí, lo ignoran. El paso previo pone el nonce en la
  petición (`x-nonce` y la cabecera de la política) y pisa lo que traiga quien pide. Next lo lee de
  ahí y lo pone en sus propios scripts.
- **Estilos.** Una etiqueta `<style>` necesita el nonce. Un atributo `style` escrito en el HTML no
  pasa nunca. Lo que React pone en `style` desde el navegador va por el modelo de objetos de CSS y
  no es un atributo, así que pasa.
- **`'report-sample'`** no deja pasar nada. Pide que el aviso de lo bloqueado traiga sus primeros
  40 caracteres. Sirve para saber qué fue, y los recorridos lo usan para reconocer lo que inyectan
  a propósito.
- **`form-action 'self'`, sin ningún origen de afuera.** Los formularios solo van a la app, también
  en una instalación con proveedor de identidad. `form-action` rige además las redirecciones que
  siguen a un envío, así que entrar con el proveedor no termina en una redirección: ver "Entrar con
  el proveedor de identidad", más abajo.
- **En desarrollo** (`next dev`, `NODE_ENV=development`) se suman `'unsafe-eval'` a los scripts y
  `'unsafe-inline'` a los estilos, sin nonce en estilos (con un nonce en la lista, el navegador no
  hace caso de `'unsafe-inline'`). El marco los necesita para mostrar sus errores. `next build` y
  `next start` corren siempre en producción: una prueba lo comprueba.

#### Lo único abierto de más: `img-src data:`

Los dibujos de los conectores van como `<img src="data:image/svg+xml,…">` (`ConnectorIcon`). Como
imagen, un SVG no corre nada ni pide nada a la red. Solo las imágenes abren `data:`, y una prueba
revisa que ninguna otra directiva lo tenga. Se descartó:

- **Servir el SVG desde una ruta de la app.** Quien abriera esa dirección tendría un documento SVG
  en el origen de la app, con lo que el SVG traiga. Es más peligroso que una imagen `data:`, que el
  navegador nunca abre como documento.
- **Ponerlo en línea en la página.** Correría dentro de la página: la política bloquearía sus
  scripts, pero también sus atributos `style`.
- **Un `blob:`.** Es otra apertura y solo existe en el navegador.

### Lo que la app agrega a la página lleva el nonce del documento

Al navegar dentro de la app, el documento no se recarga y su política sigue siendo la de la
primera respuesta. El nonce de las peticiones siguientes no le sirve. Por eso lo que se agrega
después de cargar usa el nonce del documento (`documentNonce()` en `lib/csp-nonce.ts`). Lo lee de
la propiedad `nonce` de un script: el navegador esconde el atributo, pero la propiedad lo
conserva.

- **El tema** (`ThemeStyle`): una etiqueta `<style>` que se pinta en el servidor con el nonce de
  la petición y, en el navegador, con el del documento. Al hidratar son el mismo.
- **El editor de SQL**: `EditorView.cspNonce`.
- **Los menús y diálogos de Radix** traban el desplazamiento con una etiqueta `<style>`. La
  librería que la escribe toma el nonce de `__webpack_nonce__`, la variable que también leen otras
  librerías de estilos. `components/browser-setup.tsx` la define como una propiedad que devuelve
  `documentNonce()` en el momento (y que ignora lo que se le escriba). Se descartó sumar `get-nonce`
  como dependencia directa para llamar a `setNonce`: cambia `pnpm-lock.yaml` y depende igual de que
  haya una sola copia del módulo. **Lo que supone:** que el empaquetador deja `__webpack_nonce__`
  como variable global (Turbopack lo hace; se revisó en la construcción). Si un día no la deja, la
  etiqueta de Radix sale sin nonce, el navegador la bloquea y el vigilante de los recorridos falla.
  No se pierde ni se corrompe nada.
- **Zod**, la primera vez que valida un objeto, prueba si puede armar un validador con `Function`.
  La política no lo deja, y el navegador avisa aunque Zod atrape el error. Con
  `z.config({ jitless: true })` en el navegador no lo prueba.
- **El cuadro de color** de Ajustes › Apariencia era un `style={{ background }}` pintado en el
  servidor, que la política bloquea. Ahora es un SVG con `fill`, un atributo de presentación que no
  es un estilo.
  _Nota del 25-nov-2026: además, ese SVG tiene que dibujarlo un componente de cliente. Ver
  el [ADR 0147](0147-los-svg-los-dibuja-un-componente-de-cliente.md)._
- **Escribir sobre una selección del editor.** Chrome, al reemplazar una selección que empieza en
  una palabra coloreada, pone lo escrito en un elemento con `style="color: …; font-weight: …"`
  para que se vea como lo borrado. Se probó con `contenteditable="plaintext-only"` y con
  `-webkit-user-modify`, y lo hace igual. `type-over-selection.ts` cancela ese `beforeinput` y
  hace el cambio por el editor, pasando por sus manejadores (cerrar paréntesis, autocompletar). Lo
  que entra por un método de entrada con composición no se puede cancelar y sigue por el
  navegador.

### Salir

Salir es una ruta (`POST /api/auth/sign-out`, `SIGN_OUT_PATH`), no una acción del servidor. Una
acción no deja poner cabeceras propias en su respuesta, y salir necesita `Clear-Site-Data`. La
ruta cierra la sesión, borra sus cookies y responde 303 a `/login` con:

- `Clear-Site-Data: "cache", "storage"`;
- `Cache-Control: no-store`.

Los formularios mandan la petición directo, así que también funcionan sin JavaScript. El menú de
la cuenta envía un formulario escondido (`SIGN_OUT_FORM_ID`). `signOutAction` ya no existe. La
guarda del paso previo rechaza una petición de salir que venga de otro sitio.

- **Sin `"cookies"`.** Ese valor borra las cookies de todo el dominio registrable (`ejemplo.test`
  y todos sus subdominios): cerraría la sesión de otras aplicaciones del mismo dominio. La cookie
  de sesión ya la borra la respuesta con su `Set-Cookie`.
- `"storage"` borra lo que la app guarde en el navegador (hoy no guarda nada) y `"cache"`, sus
  copias. El navegador solo hace caso de esta cabecera en un contexto seguro (https o `localhost`).

### Entrar con el proveedor de identidad

Empezar la entrada es una ruta (`POST /api/auth/oidc/start`, `OIDC_START_PATH`), no una acción del
servidor, y la pantalla de entrada la llama con un formulario normal. La ruta deja la cookie del
flujo y responde **200, con una página de la app y la cabecera `Refresh`** que lleva a la persona
a la pantalla del proveedor (`providerHandoff`, en `auth/oidc-http.ts`). No responde una
redirección.

- **Por qué no una redirección.** El navegador aplica `form-action` a cada salto de una navegación
  que nace de un formulario. Una redirección al proveedor solo pasa si la política nombra el
  origen de cada salto, y la app no los puede saber: el estándar deja que la pantalla de entrada
  esté en otro origen que el emisor, y el proveedor puede pasar por otros antes de mostrarla. Una
  página de la app que después navega es una navegación nueva, y `form-action` no la mira.
- **Un solo camino.** El envío es del navegador en los tres casos: con la página lista, con un
  clic antes de que carguen sus scripts y sin JavaScript. No depende de cuánto tarde la página en
  quedar lista.
- **La página de paso** lleva un enlace al proveedor, con su texto en los idiomas, por si el
  navegador no sigue la cabecera. No trae scripts ni estilos. Con espera cero, el navegador la
  reemplaza en el historial: volver atrás desde el proveedor lleva a la pantalla de entrada, sin
  mandar el formulario de nuevo.
- **Solo a direcciones http o https.** Si la descripción del proveedor trae otra cosa, la persona
  vuelve a la pantalla de entrada con el aviso de siempre y no queda cookie del flujo.
- La guarda del paso previo rechaza un inicio que venga de otro sitio, como antes.

### Cookies (CN-02)

Por https, las cuatro cookies (`mixto.session_token`, `mixto-mode`, `mixto-locale`,
`mixto-sidebar`) llevan `Secure` y el prefijo `__Host-`:

- el navegador solo guarda una cookie `__Host-` si va con `Secure`, con `Path=/` y sin `Domain`;
- así nadie puede escribirla en lugar de la app, ni desde una conexión sin cifrar ni desde otro
  subdominio.

Por http (una instalación de prueba en el propio equipo) van sin prefijo: el navegador no
aceptaría la cookie.

- Los nombres salen de `lib/cookie-names.ts` (`cookieName`). Que la app va por https lo dice
  `servedOverHttps()` en `server/config.ts`, según `APP_URL`; `usesSecureCookies()` la usa.
- **Las de preferencia**: `__Host-` y `Secure` también, propuesta. CN-02 pedía `Secure`; con el
  mismo prefijo, una cookie plantada desde otro subdominio tampoco cambia el idioma ni el modo de
  nadie.
- **La de sesión.** La librería, con cookies seguras, antepone `__Secure-` y no deja elegir otro
  prefijo. Por eso se le apaga (`useSecureCookies: false`) y el nombre con `__Host-` y `Secure` se
  ponen aquí. Va igual para las otras cookies que la librería escribe o borra (`session_data`,
  `dont_remember`, `account_data`). Las cookies de paso de la entrada con proveedor ya llevaban
  `__Host-`.
- **El cambio de nombre cierra una vez las sesiones abiertas** de una instalación por https. La
  cookie `__Secure-mixto.session_token` deja de leerse y cada persona vuelve a entrar. Las
  preferencias (modo, idioma, barra lateral) vuelven una vez a lo de siempre. No se lee el nombre
  de antes como respaldo, porque eso deshace lo que el prefijo protege. Las cookies viejas quedan
  en el navegador hasta que vencen, sin que nadie las lea. Las filas de sesión de la base vencen
  solas.

### Cómo se comprueba

- `e2e/cabeceras.spec.ts` revisa cada cabecera con su valor en cuatro instalaciones: modo servidor
  y modo serverless, cada una sin https y con https (`FLOWS_HTTPS` y `FLOWS_SERVERLESS_HTTPS`,
  puertos 3104 y 3105, configuradas con una dirección https y servidas por http). A cada una le
  pide:
  - una página (sus scripts llevan el mismo nonce de la política);
  - una ruta de API;
  - un archivo estático sacado de la propia página;
  - una página que no existe;
  - un envío desde otro sitio;
  - las dos rutas con token.

  Prueba además:
  - salir con https (`__Host-`, `Secure`, `Clear-Site-Data`);
  - `form-action` exactamente `'self'`;
  - que con https las preferencias solo se leen con `__Host-`;
  - las páginas con sesión sin copia, también como las pide la app al navegar;
  - que después de salir, volver atrás no muestra el espacio;
  - `tick` sin copia, con y sin el secreto.
- **El vigilante** (`e2e/fixtures.ts`) escucha `securitypolicyviolation` y la consola en cada
  página de cada contexto, también los que un recorrido abre aparte. Falla el recorrido si ve una
  violación. `src/e2e-rules.test.ts` exige que cada recorrido use ese `test` y que ninguno abra su
  propio navegador.
- **El canario** (`e2e/politica-de-contenido.spec.ts`) inyecta en una respuesta real un script,
  una etiqueta de estilo y un atributo `style`. Comprueba que no corren y que el vigilante los vio
  por sus dos caminos, también en un contexto aparte.
- `e2e/entrar-con-proveedor.spec.ts` (revisión) entra con un proveedor de mentira cuya pantalla
  está en otro origen que su emisor, en una instalación propia (puerto 3106; el proveedor, en el
  3126). Llega al proveedor y vuelve en los tres casos: con la página lista, con un clic antes de
  que carguen sus scripts y sin JavaScript. El primero sigue hasta enlazar la cuenta y entrar.
- Pruebas unitarias:
  - la ruta de empezar la entrada con proveedor y su respuesta (`oidc/start/route.test.ts`,
    `oidc-http.test.ts`);
  - la política y las cabeceras (`security-headers.test.ts`);
  - el paso previo (`proxy.test.ts`);
  - los nombres y atributos de las cookies (`cookie-names.test.ts`, `preferences.test.ts`, y
    `auth.test.ts` al entrar, renovar y salir por https);
  - `tick` sin copia en sus tres salidas;
  - `isTokenPath`.
- `e2e/datasets.spec.ts` teclea sobre una selección del editor: reemplaza, un paréntesis la
  envuelve y deshacer vuelve atrás.

## Propuestas (no estaban pedidas)

- **`no-store` en todo lo que no es un archivo de la construcción**, no solo en `/w/**` y `tick`.
  Toda respuesta de la app sale de la base o depende de quién pide (sesión, idioma), y en main
  ninguna ruta pedía guardarse: las que ponían `Cache-Control` ya decían `no-store`.
- `__Host-` también en las cookies de preferencia.
- `'report-sample'`.
- `Referrer-Policy: same-origin` en toda la app.

## Lo que cuesta

Medido en este equipo, contra la construcción de main y la de la rama, con 3000 pedidos seguidos a
un archivo estático y 750 a `/login`, en dos vueltas cada una:

| Qué                            | main           | con el arreglo |
| ------------------------------ | -------------- | -------------- |
| archivo estático, mediana      | 0,52 a 0,55 ms | 0,62 a 0,63 ms |
| archivo estático, percentil 95 | 0,80 a 0,91 ms | 1,07 a 1,08 ms |
| `/login`, mediana              | 8,5 a 9,4 ms   | 9,4 ms         |
| HTML de `/login`               | 68.422 bytes   | 69.767 bytes   |
| cabeceras de una respuesta     | 477 bytes      | 863 bytes      |

- **Los archivos estáticos pasan ahora por el paso previo.** En main los excluía su `matcher`.
  Cuesta unos 0,1 ms por archivo, sin tocar la base ni la sesión: sale antes.
- **El nonce no cambia cómo se pinta una página.** En main las 58 rutas ya eran dinámicas (`ƒ` en
  la salida de `next build`: la raíz lee la cookie de idioma). Con el arreglo son 59, por la ruta
  de salir. La diferencia en `/login` cae dentro del ruido.
- **El HTML crece 1,3 KB** (el nonce en cada script y estilo) y **cada respuesta lleva unos 390
  bytes más** de cabeceras.
- **Sin copia en caché.** Chrome no guarda en su caché de ida y vuelta una página con `no-store`:
  volver a la app con el botón de atrás, desde otro sitio, la pide de nuevo. Dentro de la app se
  navega sin recargar, así que no cambia nada.
- **Una vez, al publicar en una instalación por https**: se cierran las sesiones y las
  preferencias vuelven a lo de siempre.
- **Zod sin JIT** en el navegador valida un poco más lento: datos del tamaño de un formulario.

## Lo que queda sin estas cabeceras

- **Lo que responde Caddy por su cuenta**: el 404 de `/api/internal/*` desde afuera y el 502 o
  504 cuando ninguna instancia contesta. No llevan datos.
- **En serverless, si la plataforma sirve `/_next/static/` sin pasar por la app**, esos archivos
  llevan las cabeceras de la plataforma. Son los scripts y estilos de la construcción, con su tipo
  correcto. La guía de serverless pide no poner otra política en la plataforma: dos políticas se
  suman, y una sin el nonce bloquearía la app.

## Para las tareas que siguen

- **Nada de `style` en lo que se pinta en el servidor**: la política lo bloquea. Para lo que se
  ve, usar clases, las variables del tema o atributos de SVG. Un `style` que React pone ya en el
  navegador pasa. _Nota del 25-nov-2026: un `<svg>` o un `<math>` va en un componente de
  cliente ([ADR 0147](0147-los-svg-los-dibuja-un-componente-de-cliente.md))._
- **Una etiqueta `<style>` o `<script>` que se agregue en el navegador** lleva `documentNonce()`.
- **Un origen de afuera nuevo** (fuentes, imágenes, un servicio) va en `contentSecurityPolicy`, con
  su razón en este ADR y su prueba.
- **Cada recorrido nuevo** importa `test` de `./fixtures`. `pnpm test` falla si no lo hace.
- **Un formulario que termine fuera de la app** no se hace con una redirección ni sumando orígenes
  a `form-action`: la ruta responde una página de la app que manda a la persona, como
  `providerHandoff`.
- **Pantalla de la cuenta:** salir es un formulario `POST` a `SIGN_OUT_PATH`, no una
  acción. Sirve el formulario escondido del shell (`SIGN_OUT_FORM_ID`).
- **Una cookie nueva** se nombra con `cookieName(base, servedOverHttps())` y lleva `Secure` por
  https.
- **Una ruta nueva con un token de un solo uso** se suma a `TOKEN_PATHS` (`auth/paths.ts`), y su
  página lleva `referrer` y `robots` en su `metadata`.
- **Una respuesta que deba guardarse en caché** (una imagen pública, por ejemplo) se saca a
  propósito de `no-store` en `securityHeaders`, con prueba.
- **Mostrar la app dentro de otro sitio** pide cambiar `frame-ancestors 'none'` para esa ruta.

## Cambios de la revisión

Revisión propia antes de entrar a main (Fable 5.2, esfuerzo alto). Un hallazgo grave, arreglado
aquí, y cuatro menores que quedan para un issue. Todo lo de navegador se probó en Chromium, el
único instalado en el equipo de la revisión.

### Grave: entrar con el proveedor dependía de que la página ya estuviera lista

- **Qué pasaba.** El inicio era una acción del servidor que terminaba en una redirección al
  proveedor, y `form-action` sumaba solo el origen del emisor (`OIDC_ISSUER`). Con la página ya
  lista, la app iba al proveedor por código y funcionaba. Pero con un clic antes de que cargaran
  los scripts de la página, o sin JavaScript, el envío era del navegador: si la pantalla del
  proveedor estaba en otro origen que su emisor, Chromium bloqueaba la redirección y el clic no
  hacía nada. La pantalla de entrada es la primera que se abre, con la caché vacía: es donde más
  cabe un clic temprano.
- **Por qué es grave.** Funcionaba solo si la página quedaba lista antes del clic. El PR afirmaba
  que con JavaScript funcionaba igual, y no se reproduce. Y dejaba sin cumplir "sirve cualquier
  proveedor que cumpla el estándar" (ADR 0015). Antes de la política no había bloqueo.
- **Cómo se reproduce.** `e2e/entrar-con-proveedor.spec.ts` contra el código anterior: fallan los
  tres casos, los dos últimos con el aviso de Chromium ("Sending form data to … violates …
  form-action").
- **El arreglo.** La sección "Entrar con el proveedor de identidad". `form-action` queda en
  `'self'` y desaparece lo que la política suponía del proveedor (`formOriginsFor`).
  `startOidcSignInAction` ya no existe.
- **Se descartó:**
  - sumar a `form-action` el origen del `authorization_endpoint` leído del descubrimiento: la
    primera petición todavía no lo tiene, y no cubre los saltos que el proveedor haga después;
  - empezar con un enlace (`GET`): la guarda de otro sitio solo mira los envíos que cambian algo,
    así que otro sitio podría empezar la entrada de alguien;
  - una redirección a una ruta propia que redirija al proveedor: Chromium revisa cada salto.
- **Lo que supone.** Que el navegador sigue la cabecera `Refresh`, que es parte del estándar de
  HTML. Se probó en Chromium; en otros navegadores no se probó. Si alguno no la sigue, la persona
  ve la página de paso con el enlace al proveedor. No se pierde nada.

### Comprobado en la revisión, sin hallazgos

- **Por https de verdad** (un terminador TLS delante de la app, en Chromium): las cuatro cookies
  quedan con `__Host-` y `Secure`; el primer arranque, entrar, cambiar modo e idioma, plegar la
  barra, salir y volver atrás funcionan. Una cookie de sesión con el nombre de antes o una
  preferencia sin prefijo no abren ni cambian nada, y no dejan a nadie sin poder entrar. Los
  recorridos solo le hacían pedidos directos a la instalación https.
- **Salir:** 403 desde otro origen, con `Origin: null` y con `Sec-Fetch-Site` ajeno; cierra la
  sesión en la base (la misma cookie da 307 y 401 después); 303 también sin sesión. La ruta
  acepta un envío normal, sin JavaScript; dentro del espacio, el único que la dispara es el menú
  de la cuenta, que sí lo necesita.
- **Ninguna página trae scripts, estilos ni atributos `style` sin nonce**, y el nonce no se repite:
  todas las pantallas, con sesión y sin ella, pedidas y abiertas en Chromium. Las 60 rutas de la
  construcción son dinámicas, así que ninguna guarda su HTML con un nonce fijo.
- **Las respuestas que no son páginas** (una dirección mal formada, un 405, un 500, `/_next/image`
  y un archivo estático que no existe) llevan sus cabeceras.
- **`type-over-selection.ts` hace falta:** sin la extensión, dos recorridos que ya existían
  (`datasets.spec.ts` y `consultas-largas-editor.spec.ts`) fallan por el vigilante. No se pudo
  perder ni duplicar texto: doble clic o arrastre y teclear de inmediato, varios caracteres de
  una vez, pegar, deshacer y rehacer, composición, selección al revés y de varias líneas, y una
  edición que el navegador no deja cancelar.
- **Las cookies de la librería de sesión:** no escribe ninguna fuera de las cuatro que llevan el
  prefijo.
- **Los 22 recorridos** cambiaron solo su `import`.

### Menores (quedan para un issue)

1. **La guía de despliegue no advierte sobre HSTS.** Una instalación que pasa de https a http deja
   de abrirse por un año en los navegadores que ya la visitaron, y `includeSubDomains` alcanza a
   los subdominios del nombre de la app (a todo el dominio, si la app está en su raíz).
   `docs/despliegue/servidor.md` y `serverless.md` no lo dicen.
2. **La app no tiene pantalla de error propia** (`error.tsx`, `global-error.tsx`). Con un error
   500 sale la del marco, en inglés, y su etiqueta de estilo va sin nonce: la política la bloquea
   y avisa una violación. El texto se lee igual.
3. **La prueba nueva de `datasets.spec.ts` no falla sin `type-over-selection.ts`.** Teclea sobre
   una sola palabra, y ahí Chromium no intentó el estilo. Sí lo intenta en los dos recorridos de
   arriba, que reemplazan todo el texto de una vez: son los que de verdad cubren la extensión.
4. **`SAFE_FONT` (`lib/theme-css.ts`) deja pasar una comilla sin pareja.** Una fuente del tema con
   una comilla suelta se traga el resto de la hoja y el espacio queda sin colores. Probado en
   Chromium con comillas simples y dobles en cada fuente y en las dos: nunca aparece una regla que
   la app no escribió ni se oculta nada, solo se pierden variables. Hoy nadie puede editar el
   tema. Es anterior a este PR; va antes de la tarea que deje editarlo.

## Nota del 26-nov-2026

El diálogo de `@mixto/ui` usa Radix; un recorrido comprueba que su etiqueta `<style>` lleva el nonce. Las pestañas son propias porque las de Radix escriben `style` en el HTML del servidor. Ver el
[ADR 0161](0161-componentes-base-y-catalogo-vivo.md).

## Nota del 2026-11-26 (tarea 9 de F2)

`browser-setup.tsx` ya no importa Zod: pone `jitless` en la configuración global de Zod
(`lib/zod-jitless.ts`), con el mismo efecto, para que las pantallas que no validan no lo
descarguen (ADR 0166).
