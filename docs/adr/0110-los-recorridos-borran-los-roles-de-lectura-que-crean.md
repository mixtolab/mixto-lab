# 0110. Los recorridos borran los roles de lectura que crean

Fecha: 2026-11-22. Estado: en main, sin revisar. Arreglo (viene del "Queda abierto"
de otro cambio, ADR 0053). Lo marcado como propuesta no estaba pedido.

## Qué pasaba

Cada conexión de archivos o de recurso que un recorrido usa hace que el almacén cree un esquema y
un rol `mixto_reader_*` (ADR 0033, 0064). Los roles son del servidor entero. Lo que hacía el arnés
no los tocaba: `resetInstallation` vacía las tablas de la app, no el esquema ni el rol, y `serve.ts`
borra la base `mixto_flows*` al arrancar, y con la base se van los permisos del rol pero no el rol.
La limpieza del ADR 0053 no los toma mientras la base viva (tienen permisos en ella) ni después
(solo corre en las pruebas de `pnpm test`). Medido en esta máquina: seis roles más por corrida
completa de los recorridos, y ninguna corrida los bajaba.

## Decisión

El arnés borra lo que crea, en tres momentos (`apps/web/e2e/limpieza.ts`):

1. **Cada recorrido, al empezar** (`resetInstallation`), antes de vaciar las tablas. Ahí se borra
   lo que dejó el recorrido anterior aunque haya fallado a la mitad.
2. **`serve.ts`, antes de recrear la base**: lo que dejó una corrida cortada sin cerrar (Ctrl-C
   duro, proceso muerto), que de otro modo quedaría sin base que lo nombre.
3. **El cierre de la corrida** (`globalTeardown`), también si un recorrido falló: borra todo y
   comprueba que los roles no crecieron. Si crecieron, la corrida falla y dice cuáles.

**Se borra por la vía de la app.** Para cada fila de `connection` que dejó esquema o rol, se llama
a `dropConnection` del almacén real, el mismo que usa la app al borrar una conexión: quita el
esquema, los permisos y el rol, y deja la marca de "ya no existe" para que nada lo vuelva a crear.
Hace falta leer las filas antes de vaciar las tablas: de ahí el orden. Borrar una conexión desde
la pantalla no existe todavía (es de F6): esto es lo que hace la app por dentro al borrarla, sin
saltarse nada.

**Lo que el almacén no sabe nombrar** (un rol cuya conexión ya no tiene fila, por ejemplo porque un
recorrido vació las tablas a mitad) se borra directo (`drop owned by` y `dropRoleIfExists`), y solo
si tiene algo suyo en la base de esa instalación. El nombre de un rol lleva la base, así que
limpiar una instalación no toca el rol de otra ni los de las pruebas de `pnpm test`.

### La comprobación

`roles-antes.ts` (preparación global) anota qué roles hay; `roles-despues.ts` (cierre global) borra y
compara **por nombre**. Falla con un rol que no estaba antes y que solo tiene algo suyo en bases
de los recorridos. No compara cuántos hay en el servidor entero: un archivo de pruebas de otro
proceso, usando el mismo servidor, crea y borra sus roles a la vez, y comparar números fallaría
sin culpa de los recorridos. Con dos corridas seguidas, si cada una termina con lo mismo con que
empezó, la segunda termina como la primera. Medido con el borrado desconectado (el código de
antes): la corrida falla con la lista de los seis roles que quedaron.

### Lo que se supone, y qué pasa si falla

- **Nadie usa la instalación mientras se limpia.** Los recorridos van de a uno y el turno
  (`e2e-con-turno.sh`) impide dos corridas. Dos limpiezas a la vez sí se aguantan: el almacén toma
  sus candados y `dropRoleIfExists` aguanta que otro borre el mismo rol. **No era cierto**: `drop owned by` de dos roles de la misma base comparte la fila de la base en el catálogo y
  fallaba con `tuple concurrently updated`. Desde el [ADR 0115](0115-las-pruebas-no-dependen-de-cuanto-tarda-la-maquina-2.md)
  las limpiezas toman un candado del servidor y no corren a la vez. Si una instalación seguía
  usándose, lo peor es que la app recibiera un error de permiso al leer un rol borrado y el recorrido
  fallara con un mensaje claro: no se pierde ningún dato, son bases de prueba.
- **Una corrida muerta sin cerrar** deja roles hasta el siguiente arranque (punto 2). Hasta
  entonces, crecen; no se pierde nada.
- **La limpieza falla** (no puede conectar, un rol con permisos en otra base): el recorrido o
  el cierre falla con el error, que nombra el rol.

## Para las tareas que siguen

- Un recorrido que cree algo fuera de las tablas de la app (un esquema, un rol, un archivo en el
  servicio S3) tiene que borrarlo en `limpieza.ts`: lo que el arnés no borra, nadie lo borra.
- Cuando exista el borrado de una conexión en la app (F6), `limpieza.ts` puede pasar a pedírselo a
  la app en vez de llamar al almacén.
- Una instalación nueva de los recorridos se suma a `ALL_INSTALLATIONS` (`limpieza.ts`).
