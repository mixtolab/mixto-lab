# 0140. Comprobaciones de los documentos y los recorridos

Fecha: 2026-11-24. Estado: en main, sin revisar. Otro pendiente, carril (b) de la pasada de
mantenimiento entre F1 y F2. Lo pide el issue; lo marcado como propuesta no estaba pedido.

## Qué se decidió

Cada clase de menores que se puede mirar con un guion tiene el suyo en `scripts/`, con su prueba
`node:test` que lo corre sobre el repo de verdad. Entran al control por el paso "Guiones"
(`node --test scripts/*.test.mjs deploy/*.test.mjs`), sin tocar `ci.yml` ni `package.json`. Cada
una da rojo, nombrando archivo y línea, y también da rojo cuando no puede mirar.

### K6c: el índice de ADR (`scripts/check-adr-index.mjs`)

- Cada `docs/adr/NNNN-tema.md` tiene una fila en `docs/adr/README.md`, y cada fila un archivo. Las
  filas no llevan enlaces: se comparan por el número, y un número repetido en dos archivos o en dos
  filas da rojo.
- No puede mirar, y da rojo: la carpeta o el índice no se leen; no hay tabla, cabecera o filas;
  una fila no se entiende, queda fuera de la tabla o perdió la barra del comienzo; en la carpeta
  hay algo que no es `README.md` ni `NNNN-tema.md`; no hay ningún ADR.
- Propuesta: la etiqueta de la tercera columna para lo que sale de una pasada es `Pasada, #<issue>`.

### K6b: lo que nombran las guías vivas (`scripts/check-guides.mjs`)

- Guías vivas: `docs/instalacion.md`, `docs/despliegue/` y `docs/conectores/` (las del issue), más
  dos (propuesta): `README.md`, que es lo primero que lee quien llega y dice cómo instalar y
  probar, y `docs/seguridad/inventario-de-llaves.md`, que quien instala usa para saber qué llaves
  hay. Quedan fuera los ADR y la bitácora (cuentan lo que pasó), el registro interno y `docs/plantillas/` (nombran lo que todavía no existe) y el resto de
  `docs/seguridad/`, las mediciones y las metas (registros de una revisión o de una medida).
- Mira nombres, solo escritos como código, y los enlaces relativos (no sus anclas). Una ruta es lo
  que empieza con `apps/`, `packages/`, `deploy/`, `scripts/`, `docs/` o `.github/`; los nombres
  sueltos o relativos a la carpeta de un conector (`manifest.ts`, `testing/harness.ts`) no se
  miran, porque no dicen de qué carpeta son. Un comando es un `pnpm <guion>`; lo que va tras
  `exec` y las órdenes propias de pnpm no se miran, y las banderas se saltan (de las que llevan
  valor solo se conoce `--filter`; otra daría un aviso de más, no uno de menos). Una variable es
  un nombre en mayúsculas con guion bajo, y existe si aparece en `apps/`, `packages/`, `deploy/`,
  `scripts/` o `.github/`, sin contar los comentarios de JavaScript y TypeScript, las pruebas, los
  `.md`, los `.env.example` (son documentación: una variable que solo queda ahí ya no se lee) ni
  el propio guion. Tampoco abre los `.env` ni mira lo que dejan los recorridos y una instalación:
  tienen secretos o solo están en algunas copias.
- Las rutas que una instalación o un build crean van en `GENERADOS` y no se buscan en disco: así
  el resultado no cambia según si la copia ya se construyó. Una prueba compara esa lista con
  `.gitignore`.
- `EXCEPCIONES` va por guía, con razón; una que ya ninguna guía usa da rojo.
- No puede mirar, y da rojo: una guía, un archivo de código o un `package.json` que no se lee; una
  carpeta de guías vacía; un bloque o una comilla de código sin cerrar; ningún nombre de alguna de
  las clases.

### K4: cada pantalla con su recorrido (`scripts/check-page-walks.mjs`)

- Una pantalla es un `page.tsx` de `apps/web/src/app`. Un recorrido la abre si navega a su
  dirección o la comprueba (`goto`, `waitForURL`, `toHaveURL`), en el `.spec.ts` o en una función
  de apoyo que llama. Un comentario, un texto suelto o un `.not.toHaveURL` no cuentan.
- La dirección se lee del texto, la plantilla, la expresión regular o la constante. Lo que se arma
  en marcha vale como un segmento cualquiera, y un camino es solo de la pantalla más precisa, como
  en Next. Una expresión regular tiene que llegar al final de la dirección: `/\/login/` no abre
  `/login/link`. Una variable que llega en marcha (un enlace de invitación) y un clic sin
  comprobar la dirección no se ven: van a las excepciones. Es a propósito: la duda da rojo.
- **Teléfono** (propuesta: 480 px de ancho o menos): cuenta la visita que pasa donde un
  `test.use({ viewport })` o un `setViewportSize` de ese ancho está en efecto; en una función de
  apoyo, el ancho de donde se llama. Cada pantalla con recorrido necesita además uno en teléfono.
  La comprobación mira que se abra, no que se vea bien: eso lo afirma cada recorrido.
- Supuesto: el ancho es el del alcance escrito de `test.use` o `setViewportSize`. Una página de un
  contexto armado a mano (`browser.newContext()`) dentro de ese alcance puede tener otro ancho y
  contar igual como teléfono. Si pasa, el error es un verde de más; no toca datos.
- Una pantalla en `sinRecorrido` no se mira tampoco en teléfono, aunque un recorrido la abra sin
  que se pueda leer.
- Las excepciones están en `apps/web/e2e/sin-recorrido.json`, en dos listas (`sinRecorrido` y
  `sinTelefono`), con su razón. Una de una pantalla que no existe o que ya tiene recorrido da
  rojo. Estar en `sinTelefono` no excusa de tener un recorrido.
- No puede mirar, y da rojo: no hay pantallas o recorridos; un archivo no se lee; sus llaves o
  paréntesis no calzan; el ancho no es un número escrito, o el `test.use` usa un aparato
  (`devices`) que no se puede leer; la lista falta o no tiene su forma.
- Al entrar marcó nueve pantallas: cuatro quedan en `sinRecorrido` (tres se abren sin que se pueda
  leer y `/w/[slug]/settings` solo redirige y ningún recorrido la abre) y cinco en `sinTelefono`.
  No se escribió un recorrido nuevo.

## Para las tareas que siguen

- Una pantalla nueva entra con su recorrido, también en teléfono, o con su razón en la lista.
- K4 mira que la pantalla se abra. Que un flujo se recorra entero (paginar, un aviso, el teclado)
  sigue siendo cosa de la revisión.

- K6b no lee frases: un documento que describe mal un nombre que sí existe sigue siendo cosa de la
  revisión. Una variable que solo queda en un comentario de un `.yml`, de un `Dockerfile` o de un
  guion de consola cuenta como existente.
- Desde que esto está en main, una rama que trae un ADR sin su fila da rojo en el paso "Guiones".
- El orden de las filas no se comprueba: hoy el 0118 va antes del 0115, y las ramas que corren a
  la vez agregan filas al final.
