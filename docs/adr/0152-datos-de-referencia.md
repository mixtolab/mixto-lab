# 0152. El generador de datos de referencia

Fecha: 2026-11-25. Estado: en main, sin revisar. Tarea 27 de F2 (N3). No toca rutas
sensibles.

## Contexto

La tarea 23 mide la paridad con la vara sobre un conjunto de datos serio, y el registro interno
("Datos de referencia") pide un generador con semilla fija de una empresa de retail inventada, con
una lista de complejidades, que cargue los datos en las familias de conectores de F1. F1 no dejó
una versión chica: lo que había son las muestras `tienda` de la suite de conformidad
(`packages/connectors/src/testing/memory-source.ts`), que son de la suite y no se tocan.

## Decisión

1. **Paquete propio**, `packages/reference-data` (`@mixto/reference-data`). La única dependencia de
   fuera es `pg`, que ya estaba en el lockfile. No declara ningún conector: con eso, borrar la
   carpeta de uno sigue sin romper `pnpm install` (ADR 0081). La prueba que lee los datos por los
   conectores vive en la app, que es la que los lleva, y los toma de su registro.
2. **Determinismo.** El azar es propio y de enteros (FNV-1a y splitmix32). Cada parte (un canal,
   una tienda y un día; un producto) tiene su secuencia, sacada de la semilla y de su clave: el
   orden no cambia ningún valor y no hay que recordar una parte para generar otra. No se usa
   `Math.random`, el reloj ni `Intl`. El dinero va en la unidad mínima, como entero.
3. **Nada fijo del equipo ni del producto.** La configuración es un documento con
   `schemaVersion`: semilla, primer día, instante de corte, regla de la hora local, decimales de la
   moneda y tamaño. La regla de la hora (desfase y, si hay, cuándo empieza y termina el horario de
   verano) se entrega escrita, no como nombre de zona: la base de zonas cambia con la versión de
   Node, y con ella cambiarían los datos de una misma semilla.
4. **Llegada de datos.** Cada documento lleva `cargado_en` y solo existe si llegó hasta el corte.
   De ahí salen la hora en curso incompleta, los envíos atrasados y las correcciones de días
   cerrados. Una corrida con un corte posterior trae las filas de hechos de una anterior sin
   cambiar ninguna y suma las que llegaron después (hay prueba). No vale para `cargas`, que es un
   resumen del corte, ni para las dimensiones que muestran solo lo ya ocurrido (cierres, cambios de
   cadena y de colección).
5. **Qué total se anuncia.** El manifiesto trae filas y SHA-256 de cada tabla, y los totales "como
   quedan cargados al corte": devoluciones, notas de crédito y correcciones incluidas. La venta no
   trae filas repetidas. El tráfico sí, y anuncia las dos cifras (`visitsAsLoaded` y `visits`). Las
   sumas son de enteros; si una se pasa de los enteros exactos, la corrida se detiene.
6. **Memoria acotada.** Quedan las dimensiones, un lote de 2.000 filas por tabla, los totales por
   llave (mes, canal, marca, cadena, año), la tabla de cargas (a lo más 4 fuentes por 3.660 días) y
   las horas de hasta 64 días, que al llenarse se vacían y se recalculan.
7. **Un destino por familia.**
   - `sql`: Postgres. Un esquema nuevo, en una sola transacción: o queda entero o no queda nada. No
     escribe en un esquema que ya existe. De dos cargas al mismo, la segunda espera en
     `create schema` y falla. Cortan las esperas: la conexión (10 s), un candado (30 s) y cada
     orden (30 min, en el servidor; el cliente, 10 s después). El manifiesto queda en la tabla
     `manifiesto`.
   - `tabular`: un CSV por tabla y `manifest.json`. Se escribe en una carpeta de trabajo propia que
     al final toma el nombre pedido. De dos corridas a la misma carpeta, una la toma entera y la
     otra falla y borra lo suyo. Una corrida matada a la fuerza deja su carpeta `.…parcial-…`.
   - `api`: un servicio HTTP de solo lectura, por páginas, bajo `/v1`, con ficha. Guarda en memoria
     lo que sirve, con un tope de 600.000 filas: si las tablas pedidas lo pasan, no parte. Por
     omisión, tráfico, dotación y presupuestos. Escucha solo en este equipo.

   BigQuery es de la familia `sql` y no tiene destino propio: haría falta el servicio de verdad. Las
   planillas en línea y los archivos remotos leen los mismos CSV, una vez subidos a su servicio.
8. **La página de referencia todavía no existe** (tarea 23). La condición de terminada se comprueba
   contra lo que la va a alimentar: los totales anunciados contra consultas directas a lo cargado
   (`postgres.test.ts`) y contra lo que entregan los conectores de Postgres, de archivos y de API
   (`apps/web/src/server/reference-data.test.ts`).

## Las complejidades, y dónde se comprueba cada una

Cada fila de la tabla del registro interno es un `describe` con su nombre en
`packages/reference-data/src/complexities.test.ts`.

| Área             | Cómo está en los datos                                                                                                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ventas           | Cuatro canales con reglas propias (tabla `canales`); devoluciones y cambios con líneas en negativo; notas de crédito sin unidades; descuento por línea y por boleta, prorrateado; instante y hora local |
| Tiempo           | Cuatro años; calendario de semanas con trimestres 4-5-4 y un año de 53 semanas; Pascua y feriados por semana del mes; cuatro eventos de nombre inventado; días de 23 y 25 horas                         |
| Llegada de datos | Envíos atrasados que llegan entre dos y siete días después, correcciones de 2 a 12 días después con la fecha del día cerrado, corte a media hora, un día de venta que nunca llega                       |
| Tiendas          | Una apertura, un cierre, una remodelación y dos cambios de cadena con su historia; el nombre se escribe distinto en `trafico`, y cadena y marca en `presupuestos`                                       |
| Productos        | Departamento, categoría y subcategoría; color y medida; historia de colecciones; sin clasificar; imágenes, algunas faltan (son direcciones de un dominio reservado: no hay archivos)                    |
| Metas            | Importe y unidades por mes, cadena y marca                                                                                                                                                              |
| Otras fuentes    | Tráfico (llega al día siguiente), dotación (el lunes siguiente), inventario (foto diaria, a la mañana siguiente) y la tabla `cargas`                                                                    |
| Permisos         | `usuarios_prueba` y `permisos_prueba` (marca y tienda, con `*`, y una persona sin nada); las columnas personales van marcadas en `schema.ts`                                                            |
| Volumen          | El tamaño `completo` (abajo)                                                                                                                                                                            |
| Suciedad         | Nulos, envíos de tráfico repetidos, clientes repetidos escritos distinto, códigos, medidas y horas como texto, textos con comillas, saltos de línea, tabulación, fórmula, etiquetas y otros alfabetos   |

**Qué queda sin cargar.** El tamaño `completo` se generó entero sin destino, pero no se cargó en
ninguna base ni se escribió en archivos: el Postgres de las pruebas comparte 4 GB con otros
contenedores. Las pruebas usan `chico` y tamaños menores.

## Cifras

Medidas en un Mac con Apple M4 Pro y 24 GB, con Node 24 y la configuración de semilla `referencia`, desde
2022-11-01, corte 2026-11-01T18:30:00Z, dos decimales, horario de verano inventado y
`"size": "completo"`:

```sh
/usr/bin/time -l pnpm --filter @mixto/reference-data generate resumen --config completo.json
```

Sin destino (`resumen`): genera, suma y calcula las sumas de control, sin escribir ni cargar.

| Qué                            | Cifra                 |
| ------------------------------ | --------------------- |
| Líneas de venta                | 44.551.446            |
| Documentos de venta            | 24.889.289            |
| Fotos de inventario            | 20.915.280            |
| Horas de tráfico y de dotación | 2.099.532 y 2.065.776 |
| Clientes                       | 400.000               |
| Tiempo                         | 144 s                 |
| Memoria residente máxima       | 316 MB                |

## Cómo se usa

```sh
cat > referencia.json <<'JSON'
{"schemaVersion":1,"seed":"referencia","from":"2022-11-01","cutoff":"2026-11-01T18:30:00Z",
 "clock":{"offsetMinutes":60,"daylight":{"offsetMinutes":120,
  "starts":{"month":3,"week":-1,"weekday":6,"hour":2},
  "ends":{"month":10,"week":-1,"weekday":6,"hour":3}}},
 "currencyDecimals":2,"size":"chico"}
JSON
pnpm --filter @mixto/reference-data generate resumen --config referencia.json
pnpm --filter @mixto/reference-data generate csv --config referencia.json --salida datos
REFERENCE_DATA_DATABASE_URL=postgres://… pnpm --filter @mixto/reference-data generate postgres --config referencia.json --esquema referencia
REFERENCE_DATA_API_TOKEN=… pnpm --filter @mixto/reference-data generate api --config referencia.json --puerto 4321
```

La dirección de la base y la ficha entran por variables de entorno, no como argumentos. Es una
herramienta de quien desarrolla: una instalación de la app no la necesita ni la lleva.

Para conectarlo a la app con una cuenta que solo lee, después de cargar:

```sql
create role lector login password '…';
grant usage on schema referencia to lector;
grant select on all tables in schema referencia to lector;
```

## Supuestos, y qué pasa si fallan

- La regla de la hora admite cambios entre la 1 y las 4 y un adelanto de hasta 60 minutos. Una
  zona que cambia a medianoche o que cambió de regla en la historia no se puede escribir: la
  configuración se rechaza o los datos usan una sola regla. No se pierde nada.
- Para que un agrupado por hora de la app calce con `hora_local`, la zona que se configure en la
  app tiene que cumplir la misma regla. `fecha_negocio` y `hora_local` vienen guardadas y no
  dependen de eso.
- El calendario elige el mes en que termina el año comercial para que haya un año de 53 semanas
  entero dentro de la historia. Con una historia de cuatro años siempre lo hay (prueba con 732
  comienzos, de 2000 a 2060). Con una más corta puede no haberlo.
- Casi todas las devoluciones apuntan a una venta que está. Las que no, son del día que nunca
  llegó o de un envío que todavía no entra: así pasa en una fuente real.

## Para las tareas que siguen

- **Tarea 23:** cargar con el destino `postgres`, y comparar cada número de la página con
  `manifiesto.contenido->'totals'` y con una consulta directa. Las consultas de
  `postgres.test.ts` sirven de punto de partida (la venta por cadena se une con
  `tiendas_cadena` por rango de fechas, y por año comercial con `calendario`).
- La carga grande, de `mediano` hacia arriba, y su tiempo, quedan por medir cuando la 23 lo
  necesite. Si la carga por lotes con `unnest` no alcanza, la alternativa es `copy`, que pide una
  dependencia nueva.
- El inventario es una serie propia: no sale de la venta. Si un widget cruza los dos, habrá que
  derivarlo.
- El presupuesto cubre solo la venta con tienda (los canales sin tienda no tienen cadena).
- F6 puede publicar estos datos como ejemplo del producto.
- `permisos_prueba` nombra las marcas por su nombre y las tiendas por su código, con `*` para
  todo, y las tablas de hechos llevan `marca_id` y `tienda_id`. Para probar los permisos de la app
  con el contrato de acceso (ADR 0032), el dataset tiene que traer las columnas del nombre y del
  código, y el `*` pasa al comodín del contrato.

## Cambio de rubro (26-dic-2026)

El equipo decidió, antes de publicar el repo, que la empresa inventada fuera de hogar y ferretería, para
que no se parezca a ningún negocio real conocido. Cambian los departamentos, las categorías, las
medidas, los nombres de producto difíciles y la forma del número de documento de las personas. La
columna `talla` de `variantes` pasa a `medida`. Las cadenas, las marcas, las tiendas, las
cantidades y los totales de la venta local quedan igual. Cambia la venta en el exterior en moneda
base: la moneda inventada `XBB` pasa a `XQB` (`XBB` es un código ISO real) y, como el código entra
en la semilla de sus tipos de cambio, cambian esos tipos y lo que se calcula con ellos. Las cargas hechas antes de este cambio hay que rehacerlas:
los datos se generan, no se guardan, así que no hay nada que convertir.
