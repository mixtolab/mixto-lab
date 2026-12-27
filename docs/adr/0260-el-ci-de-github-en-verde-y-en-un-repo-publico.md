# 0260. El CI de GitHub, en verde y listo para un repo público

Fecha: 2026-12-26. Estado: propuesta, sin revisar. Cierra otro cambio. Toca rutas sensibles
(`.github/workflows/`), así que pasa por revisión propia.

## Qué pasaba

El CI estaba en rojo en main (9934499) y lo tapaba todo: dos pruebas de guiones fallaban antes de
que `pnpm test` llegara a las pruebas de los paquetes, que por eso no corrían nunca en GitHub.

1. Las pruebas que instalan una copia del repo resolvían sin red (`pnpm install --offline`). Resolver
   de nuevo pide el índice de versiones de cada paquete, que una máquina recién instalada no tiene.
2. Las capturas de referencia de los componentes eran solo de macOS.
3. El recorrido de variables del visor leía la vista antes de que la app atendiera «atrás».
4. En `en-IN` la marca de la tarde depende de los datos de idioma del Node: «pm» en el Node oficial
   (CLDR 48: la imagen que se entrega y CI) y «PM» en el de Homebrew (CLDR 49).
5. Con un paquete corriendo al lado de otro, pruebas de medio segundo pasaban los 5 s de su plazo.

## Decisión

- **Esas instalaciones usan `--prefer-offline`**: el índice guardado y la red solo para lo que falta.
  Lo que comprueban (que se instala sin la carpeta de un conector o con un widget nuevo) no cambia.
- **El navegador de los recorridos corre en la imagen oficial de Playwright**, con la versión del
  repo y fijada por su huella (`scripts/navegador-de-recorridos.mjs`). La app, la base y los
  recorridos siguen en el equipo y el navegador llega a ellos por su conexión (`exposeNetwork`). Las
  capturas de Linux se dibujan ahí, en CI y al regenerarlas, también desde un Mac. Las de macOS
  siguen como estaban.
- **Se retoman con `pnpm capturas:linux`** (pide Docker y el Postgres de los recorridos): arma la
  app, levanta el navegador, corre los recorridos con capturas y lo apaga. Reescribe solo las de
  Linux que cambiaron o faltan, y cada diferencia se mira antes de guardarla. Una prueba comprueba
  que no haya capturas en un recorrido que el comando no corra.
- **El texto esperado de `en-IN` sale de la versión de CLDR** del Node que corre. Cada versión sigue
  exigiendo el texto exacto. Corrige lo que el ADR 0164 decía: el Node oficial 24.22.3 trae CLDR 48,
  no 49.
- **En CI las pruebas corren un paquete a la vez** (`TURBO_CONCURRENCY=1`, `COMPUERTA_PARALELO=1`).
  Cada vitest ya usa todos los núcleos. El trabajo «Pruebas» pasa de 30 a 120 minutos de tope: en 4
  núcleos la compuerta sola tardó 35.
- **«Flujos» pasa de 20 a 45 minutos de tope.** En 4 núcleos solo los recorridos tardaron entre 12
  y 13 minutos; con instalar, armar y bajar la imagen del navegador se acercaba a los 20, y con el
  repo privado la máquina es de 2 núcleos.
- **Dos plazos suben porque el trabajo es el que la prueba necesita** (ADR 0207): arrancar dos
  procesos con la app (`query-run-prune.test.ts`, 60 s) y borrar la copia del repo con todo
  instalado (`crear-conector.test.ts`, 120 s). Ninguna de las dos mira el tiempo.
- **Para un repo público**: el flujo corre con `pull_request` (nunca `pull_request_target`) y con
  permiso de solo lectura. El único secreto es `MIXTO_BLOCKED_HASHES`, la lista privada de palabras
  prohibidas (ADR 0216): solo lo lee el paso de esa regla y un PR desde un fork no lo recibe. Ahora
  además las acciones van fijadas por su commit y el `checkout` no deja el token guardado en el repo.
- **La lista privada es obligatoria en main.** Como los PR de fuera no la reciben, la corrida sobre
  main es la que los vigila: en un push a main de un repo que no es fork el control falla sin ella
  (`MIXTO_REQUIRE_BLOCKED_HASHES`). En los demás casos avisa. Antes salía en verde sin vigilar nada.
- **El control corre también si se llama por un enlace.** Resuelve la ruta con que lo llaman antes
  de compararla: sin eso, en macOS (la carpeta temporal está tras un enlace) salía en verde sin
  revisar nada.

## La imagen del servidor no repite la revisión de tipos

En un Mac con 4 GB para Docker, armar la imagen se quedaba sin memoria en la revisión de tipos.
Medido en 4 núcleos, sumando lo que no se puede liberar (`rss` y `shmem` del contenedor):

| Armado                | Lo más alto | Con tope de 3 GB | Con tope de 2 GB |
| --------------------- | ----------- | ---------------- | ---------------- |
| Con revisión de tipos | 3,5 GB      | se corta         | se corta         |
| Sin ella              | 2,2 GB      | pasa             | se corta         |

El Dockerfile pone `MIXTO_BUILD_SKIP_TYPECHECK=1` y la configuración de Next no revisa los tipos
solo en ese caso. Los siguen revisando los trabajos «Tipos» y «Build» de CI, y una prueba
(`deploy/dockerfile.test.mjs`) falla si se quitan. Quien arme la imagen con código propio (un
conector suyo) tiene que correr `pnpm typecheck`: un error de tipos ya no detiene la imagen.

## Qué se supone, y qué pasa si falla

- **Que la misma imagen dibuja igual en cualquier máquina amd64.** Si no, el recorrido da rojo y
  muestra la diferencia.
- **Que al subir Playwright se cambia la imagen.** Una prueba compara las dos versiones.
- **Que las acciones fijadas se suben a mano** cuando haga falta: no reciben arreglos solas.
- Nada de esto guarda ni toca datos.

## Queda abierto

- **`NODE_OPTIONS=--max-old-space-size` anula el tope de memoria de los hilos de formas** (ADR 0175):
  con esa opción, `resourceLimits` no rige y un hilo crece hasta ese valor. Lo muestran tres pruebas
  de `shape-runner` y `worker-pool`, que dan rojo en un equipo con esa variable puesta (las sesiones
  en la nube). CI y la imagen no la ponen. Es del producto y no se arregla aquí.
- Otros guiones comparan su ruta sin resolver el enlace y, llamados por uno, salen sin hacer nada.
- Ajustes del repo que no viven en el código: pedir aprobación para correr el CI de quien aporta por
  primera vez, y marcar los trabajos como obligatorios en main.

> **Nota del 2026-12-27.** Los demás guiones ya preguntan lo mismo en un solo sitio,
> `deploy/llamado-directo.mjs`, que resuelve los enlaces; el programador de la imagen lo lleva a su
> lado. Una prueba falla si un guion vuelve a comparar `argv[1]` por su cuenta. No se usa
> `import.meta.main`: no existe antes de Node 24.2 y ahí el guion tampoco haría nada, y el repo
> admite desde el 24. El generador de la lista de contraseñas, dentro de `apps/web`, no puede
> importar fuera de su paquete y resuelve la ruta él mismo.
