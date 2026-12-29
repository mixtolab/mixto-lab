# 0081. La app descubre sola los conectores instalados

Fecha: 2026-11-20. Estado: aceptada, revisada (frontera F1-2; ver "Cambios de la revisión", al final).

Tarea 27 de F1. **Aprobada por el equipo el 2026-11-20** la salida A de "Qué choca", que
cambia una regla de `CLAUDE.md`. Lo marcado como propuesta no estaba pedido.

## Qué pasaba

Sumar un conector obligaba a tocar dos archivos de la app: la dependencia en
`apps/web/package.json` y una línea en `INSTALLED` de `apps/web/src/server/connectors.ts` (ADR 0044
dejó eso medido y abierto). La condición de terminada de la tarea 27 es que sumar uno solo cambie
su carpeta y el lockfile.

## Qué choca

La regla de `CLAUDE.md` ("cada paquete declara en su `package.json` los paquetes del repo que usa",
que revisa `scripts/check-deps.mjs`) pide el cambio que la tarea quiere evitar: para importar
`@mixto/connector-x` la app tiene que tenerlo como dependencia, y un archivo generado puede escribir
el `import` pero no lo hace resoluble. Salidas que se vieron: (A) que `.pnpmfile.cjs` le agregue los
conectores a la app al instalar; (B) una excepción a la regla con enlaces hechos fuera de pnpm; (C)
dejar la línea a mano. El equipo aprobó la A: la declaración sigue siendo real (pnpm la instala y el
lockfile la guarda), y la regla se afina en vez de aflojarse.

## Decisión

1. **Una sola regla de qué es un conector** (`scripts/connectors-installed.cjs`): las carpetas
   `packages/connector-*` con un `package.json` válido cuyo nombre es `@mixto/connector-<carpeta>`,
   en orden fijo por nombre. Lo usan `.pnpmfile.cjs`, el generador y `check-deps`; nada repite la
   lista. La plantilla se salta con `mixto.template: true` en su `package.json` (`pnpm
   connector:new` lo quita de la copia). Una carpeta con solo restos de instalación
   (`node_modules`, que git deja al cambiar de rama) no cuenta como conector a medias.
2. **`.pnpmfile.cjs`** (`readPackage`, solo para `@mixto/web`): suma cada conector como
   `workspace:*`. `apps/web/package.json` deja de listarlos. El lockfile guarda las dependencias
   reales de `apps/web` y la huella del pnpmfile (`pnpmfileChecksum`).
3. **El registro de la app se genera**: `scripts/generate-connectors.mjs` escribe
   `apps/web/src/server/connectors.generated.ts` (no se sube: `.gitignore`) con un `import * as`
   por conector y su función de creación. Lo corren solos `build`, `dev`, `test` y `typecheck` de
   `apps/web` (`package.json`), y turbo lo vuelve a generar aunque acierte la caché (ver "Cambios
   de la revisión"). La
   función de creación la dice el conector en su `package.json` (`mixto.factory`), sin tocar su
   código. `connectors.ts` ya no nombra ningún conector: arma el registro con
   `buildConnectorRegistry`.
4. **Errores claros al armar, nunca un registro distinto en silencio**: un conector a medias (sin
   `package.json`, JSON roto, otro nombre que su carpeta, sin `mixto.factory`, sin archivo de
   entrada) detiene el generador y el `pnpm install` (el pnpmfile lanza), con **todos** los
   problemas listados; uno que `pnpm install` no enlazó todavía dice "corre `pnpm install`"; una
   función que no existe, o dos conectores con el mismo `id`, lanzan al armar el registro y nombran
   los paquetes.
5. **`check-deps` no se afloja**: para `apps/web`, lo declarado es su `package.json` más lo que
   suma la regla, y se compara con el importador `apps/web` de `pnpm-lock.yaml`: falla si el
   lockfile no instala justo eso (un conector sin lockfile actualizado, o uno que sobra). Un import
   de un paquete del repo que no esté declarado ni sea un conector sigue fallando.
6. **`next.config.ts`** lee de `node_modules/@mixto` (lo que pnpm enlazó a la app) qué paquetes
   compilar, en lugar de `package.json`, porque ahora hay dependencias que no están ahí.
7. **Imagen del modo servidor**: `COPY . .` ya trae `.pnpmfile.cjs` y el módulo que carga, y
   `pnpm fetch` no los necesita (solo lee el lockfile); la instalación con lockfile congelado sí los
   corre. Una prueba rápida (`deploy/dockerfile.test.mjs`) vigila que no los saque `.dockerignore`.
8. **`CLAUDE.md`**: la regla dice ahora que los conectores se los agrega a la app `.pnpmfile.cjs`.

## Cuidado de la cadena de dependencias (ADR 0049)

`.pnpmfile.cjs` es código que corre en la máquina de quien instala. Por eso: es corto, solo lee
archivos del repo (`packages/*/package.json`), no usa la red ni ejecuta nada del paquete, y su huella
(`pnpmfileChecksum`) va en `pnpm-lock.yaml`. Se comprobó que `pnpm install --frozen-lockfile` falla
con `ERR_PNPM_LOCKFILE_CONFIG_MISMATCH` si el pnpmfile cambia sin el lockfile (lo repite la prueba
de la plantilla). **Límite**: la huella cubre `.pnpmfile.cjs`, no `scripts/connectors-installed.cjs`, que él carga.
Si esa regla cambia la lista de conectores, el lockfile deja de calzar con las dependencias de la
app y `pnpm install --frozen-lockfile` y `check-deps` fallan; si cambia sin alterar la lista (por
ejemplo, qué se valida), nada lo detecta. Ninguno de los dos archivos está todavía en
`docs/templates/sensitive-routes.txt`: **propuesta** sumarlos, para que un cambio suyo lleve
revisión propia. Este PR pasa por esa revisión porque lo dice.

## Turbo

La app ya no declara los conectores en su `package.json`, así que turbo no los ve como dependencia
suya: sin más, cambiar un conector dejaba `build`, prueba y `typecheck` de la app como acierto de
caché. Se midió (el hash de `@mixto/web#build` no cambiaba al editar un conector) y se arregló con
`apps/web/turbo.json`, que nombra como entradas la regla y el código de los paquetes del repo; con
eso el hash cambia al editar un conector, al sumar uno y al editar un paquete que un conector usa.
`scripts/turbo-connectors.test.mjs` lo mide con turbo de verdad (ver "Cambios de la revisión").

**Nota del 26-nov-2026:** la tarea `test` ya no usa la caché de turbo, en la app ni en ningún
paquete. Desde la revisión tampoco la usan `build` ni `typecheck`: lo que este ADR dice de
resultados guardados ya no vale para ninguna tarea. Las entradas siguen porque
`scripts/turbo-connectors.test.mjs` mide su hash ([ADR 0165](0165-tests-run-without-the-turbo-cache.md)).

## Qué se supone

- Que el nombre del paquete es `@mixto/` más el de su carpeta. Si no, el armado se detiene.
- Que la app debe llevar **todos** los conectores del repo. Una instalación que quiera llevar solo
  algunos no está resuelta: sería otra decisión (propuesta: un campo en la configuración de la
  instalación que filtre el registro, sin tocar paquetes). Si se quisiera hoy, se borra la carpeta.
- Que `pnpm install` corre antes de `build`/`test`/`dev`. Si no, el generador lo dice en vez de fallar
  con un `Module not found`.

## Para las tareas que siguen

- Un conector nuevo (22, 23, 28...) se crea con `pnpm connector:new`, que ya deja `mixto.factory`;
  no se anota en la app. Lo único que sube fuera de su carpeta es `pnpm-lock.yaml`.
- `pnpm install` es obligatorio después de crear la carpeta; sin él, la app no lo enlaza.
- No volver a nombrar un conector en `apps/web` (código ni `package.json`): la prueba de la
  plantilla (`verificacion/crear-conector.test.ts`) falla si aparece.
- Los recorridos y pruebas que quieran un registro propio siguen usando
  `globalThis.__mixtoConnectorRegistry` (`e2e/conectores-de-prueba.ts`).
- Si hace falta que una instalación elija sus conectores, ver "Qué se supone".
- `deploy/server/image-connectors.test.mjs` (`pnpm test:server-image`) exige un caso por conector
  instalado (ADR 0046): un conector nuevo hace fallar esa prueba hasta que tenga su caso. No es un
  cambio a la app y la prueba de la plantilla no lo mide, pero sigue siendo un archivo fuera de la
  carpeta del conector: queda abierto, ver el PR.

## Cambios de la revisión

Revisión propia (2026-11-20), en otra sesión y desde cero. Tres hallazgos graves,
arreglados en el PR de revisión, cada uno con una prueba que falla sin el arreglo. Los menores
quedaron en el informe de la revisión, para un issue.

**Lo que la revisión cambió**

1. **El registro quedaba viejo, o faltaba, cuando turbo acertaba la caché.** El generador corría
   dentro del script de `build`, prueba y `typecheck`; si turbo da la tarea por buena, el script no
   corre. Reproducido: con `typecheck` ya en caché, borrar `connectors.generated.ts` o dejarle un
   conector de más y repetir daba "FULL TURBO" y el archivo seguía igual. Y con ramas de verdad,
   en una copia: `typecheck` en una rama con cuatro conectores, pasar a otra con cinco, instalar y
   `typecheck`, volver a la de cuatro e instalar. Ahí `typecheck` acertaba las 6 tareas y el
   registro seguía con cinco; `check-deps` fallaba con "connectors.generated.ts: importa
   @mixto/connector-… sin declararlo", y repetir `typecheck` no lo arreglaba. La afirmación de
   este ADR ("no puede quedar viejo ni depende de un paso a mano") no se cumplía. Lo que turbo
   guarda del `build` (`.next`) sí corresponde a sus entradas: lo viejo era el archivo en disco,
   que leen `pnpm lint`, el editor y una prueba corrida a mano.
   _Arreglo:_ `apps/web` tiene un script `conectores` y `apps/web/turbo.json` una tarea
   `conectores` **sin caché** de la que dependen `build`, prueba y `typecheck`: turbo la corre
   siempre, antes que ellas, también cuando aciertan. Con el arreglo, la misma ida y vuelta deja
   el registro con cuatro. Los scripts siguen generando por su cuenta, para quien no pasa por
   turbo (la imagen del modo servidor, serverless, `pnpm --filter`).
2. **Turbo no veía los paquetes del repo que usa un conector.** Las entradas de la app nombraban
   solo `packages/connector-*`. Un conector puede usar un paquete del repo que la app no declara, y
   ese código entra a la app por el conector. Reproducido: con un conector que depende de un
   paquete así, editar ese paquete no cambiaba el hash de `build` de la app. Hoy ningún conector lo
   hace (usan `connectors`, `core` y `query`, que la app declara), y nada de lo que llega a main o
   a una instalación usa la caché de turbo (el control local corre sin ella, `ci.yml` no la guarda
   y la imagen arma con `pnpm --filter`): el daño posible era un resultado viejo en la copia de
   quien desarrolla. Cuenta como grave porque era un supuesto que nadie había escrito y lo robusto
   cabía. _Arreglo:_ las entradas son `packages/*/package.json` y `packages/*/src/**`: el código
   de todos los paquetes del repo. Cuesta que la app se vuelva a armar cuando cambia un paquete
   que no usa.
   **Qué se supone:** que el código que un conector (o un paquete que solo usa un conector) le
   entrega a la app vive en su `src/`. La plantilla lo deja así. Si un conector importa desde
   `src/` un archivo suyo de otra carpeta, un cambio en ese archivo no mueve el hash de la app y
   turbo puede dar por bueno un resultado guardado, en la copia de quien desarrolla; no pierde ni
   daña datos, y `turbo run … --force` lo rehace. No se abrió a toda la carpeta porque las
   entradas que se nombran no respetan `.gitignore` (medido: entran `node_modules`, `.turbo` y
   `dist`, y el hash cambiaría en cada corrida). Queda en los menores.
3. **El generador escribía encima del registro.** `writeFileSync` vacía el archivo y después lo
   llena: quien lo lee en ese momento lo ve vacío. Reproducido con tres generadores a la vez
   sobre una copia sin registro (lo que hace `turbo run typecheck test build`) y un lector que
   mira sin parar: 14 lecturas a medias en 150 vueltas. Un `tsc` o una prueba leen una sola vez,
   así que la ventana real es mucho más chica, pero existe. _Arreglo:_ `replaceFile` escribe en un
   archivo aparte de la misma carpeta, con un nombre al azar, y lo cambia de nombre: quien lee ve
   el registro de antes o el nuevo, enteros. Ese archivo aparte está en `.gitignore`.

Las pruebas: `scripts/turbo-connectors.test.mjs` dejó de mirar el texto de `turbo.json` (pasaba con
los dos primeros huecos) y ahora corre `turbo --dry=json` sobre una copia de los archivos del repo:
comprueba que las tres tareas dependen de la tarea sin caché y que conservan lo que pide la raíz,
y que el hash cambia al editar un conector, la regla, el generador, al sumar un conector y al
editar un paquete que solo usa un conector. `scripts/connectors-installed.test.mjs` comprueba el
reemplazo de una vez con un segundo nombre para el archivo de antes, que tiene que seguir entero.

**Lo que la revisión midió y se sostiene**

- **La regla de dependencias no pide menos que en main.** `check-deps` falla si la app importa un
  paquete del repo que no declara, si importa la plantilla, si otro paquete importa un conector
  que no declara, si hay un conector que el lockfile no tiene, si el lockfile trae uno que ya no
  está y si un conector no tiene `mixto.factory`. Además ahora exige que el lockfile instale para
  `apps/web` justo lo declarado: un `.pnpmfile.cjs` que le sume a la app otro paquete del repo,
  con el lockfile regenerado, tampoco pasa.
- **El código que corre al instalar.** `pnpm install --frozen-lockfile` falla con
  `ERR_PNPM_LOCKFILE_CONFIG_MISMATCH` si cambia `.pnpmfile.cjs` sin el lockfile, y con
  `ERR_PNPM_OUTDATED_LOCKFILE` si cambia la regla de modo que la lista sea otra. `pnpm fetch`
  funciona sin el pnpmfile. `pnpm add` en la app no escribe los conectores en su `package.json`.
- **La imagen del modo servidor.** `pnpm test:server-image` pasa (5 de 5). Con un quinto conector
  inventado, la imagen lo lleva sin tocar nada.
- **La condición de terminada.** `verificacion/crear-conector.test.ts` pasa: fuera de la carpeta
  del conector solo cambia `pnpm-lock.yaml`, y la app lo lista.
- **Lo que no se aflojó.** La prueba de la plantilla mide ahora los archivos que git no ignora, en
  vez de todo el árbol: es lo que puede subir en un PR. Su plazo de preparación pasó de 280 a
  400 s porque hace más (dos instalaciones completas, los tipos y una prueba de la app); tarda 20 s
  con la máquina libre.

**Lo que queda abierto**

- **La prueba de la imagen pide un caso por conector, escrito en ella.** Con un quinto conector,
  `pnpm test:server-image` falla en "cubre todos los conectores instalados en la imagen" hasta que
  alguien edite `deploy/server/image-connectors.test.mjs`. No incumple la condición de terminada
  de la tarea 27, que nombra su prueba (la de la tarea 20) y hoy ningún control corre la de la
  imagen. Sí incumple el criterio "universal de verdad" de la frontera F1-2 en cuanto otro cambio la
  ponga en el control: otro cambio no se puede cerrar solo con conectarla. _Propuesta:_ que el caso
  viaje con el conector (su arnés de conformidad ya sabe levantar una fuente de mentira y abrir
  una conexión) y que la prueba de la imagen los descubra como `pnpm conformance:connectors`.
- **Rutas sensibles.** Ni `.pnpmfile.cjs` ni `scripts/connectors-installed.cjs` caen hoy en
  `docs/templates/sensitive-routes.txt`, y deberían, junto con `scripts/generate-connectors.mjs`:
  los dos primeros corren en la máquina de quien instala y al construir la imagen, y los tres
  deciden qué código entra a la app. La huella del lockfile cubre solo el primero.
- Después de cambiar de rama, `pnpm lint` puede leer un registro viejo si todavía no corrió
  `build`, prueba, `typecheck` ni `dev`: lo dice nombrando el archivo, y cualquiera de ellos, o
  `pnpm --filter @mixto/web conectores`, lo arregla.
- Después de cambiar de rama, la carpeta de un conector que ya no está queda con su
  `node_modules`. La regla la salta, pero `check-deps` se cae al leer su `package.json` (ENOENT,
  sin decir qué hacer) hasta que alguien la borra. Ya pasaba en main con cualquier paquete.

## Nota del 2026-11-26 (tarea 9 de F2)

El mismo patrón descubre ahora los widgets (`packages/widget-*`): `.pnpmfile.cjs` se los suma a la
app y `generate-connectors.mjs` escribe además sus dos registros. Ver el ADR 0166.
