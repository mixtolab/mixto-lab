# 0219. La venta en el exterior y más destinos en los datos de referencia

Fecha: 2026-12-26. Estado: aceptada, revisada. Amplía el [0152](0152-datos-de-referencia.md).

## Contexto

Para probar el motor y el modelo de datos, el equipo pidió un conjunto inventado que se cargue en cada
tipo de fuente. El del ADR 0152 ya traía casi todo, menos varias monedas, varias zonas horarias,
los destinos Excel y JSON, y la comprobación de que todas las fuentes respondan lo mismo.

## Decisión

1. **Tablas nuevas, sin tocar las que había.** `monedas`, `sucursales_exterior`, `tipos_cambio` y
   `pedidos_exterior`. Las 24 tablas anteriores salen byte a byte iguales (hay prueba contra un
   manifiesto guardado), así que la paridad de la tarea 23 no cambia.
2. **Todo inventado.** Los códigos de moneda son de la serie X, que no es de ningún país. Las
   reglas de hora de cada sucursal van escritas en el generador, como sus nombres: no se usa la
   base de zonas del equipo.
3. **Una sola regla de conversión**, escrita en `international-totals.ts` y repetida en SQL en
   `postgres.test.ts`: último tipo de cambio con fecha igual o anterior al día local, redondeado a
   los decimales de la base.
4. **Respuestas comprobables desde cualquier fuente.** `InternationalTally` recalcula los totales
   desde las filas que una fuente entrega, con memoria que no crece con los pedidos. Cada conector
   que se puede simular tiene una prueba que los compara: Postgres, archivos (CSV y Excel) y API en
   la app; archivo remoto (S3 y carpeta en la nube) y planilla en línea en su propio paquete, que
   declara `@mixto/reference-data` como dependencia de desarrollo (la app no puede importar las
   ayudas de prueba de un conector sin nombrarlo).
5. **El manifiesto pasa a la versión 2** y se lee también la 1, con las tablas nuevas en cero. La
   configuración sigue en la 1.
6. **Destinos nuevos.** `xlsx` (un libro por tabla, por trozos, con `fflate`, que ya estaba en el
   repo) y `json` (una fila por línea, con el esquema al lado en la forma de `bq load`).
7. **BigQuery no se simula.** El emulador comunitario se cae en el ensayo que el conector hace antes
   de cada consulta. Detalle y cuadro de todas las fuentes en
   [datos-de-prueba.md](../datos-de-prueba.md).

## Supuestos, y qué pasa si fallan

- Los simuladores de S3, Drive y planillas reflejan la documentación pública. Si el servicio real
  difiere, la prueba pasa y el conector puede fallar al usarlo: falla la lectura, no se pierde
  nada. Se cierra con una prueba contra cada servicio real.
- El paseo del tipo de cambio puede alejarse mucho del valor inicial en historias largas. Solo
  cambia las cifras: el total anunciado se calcula con los tipos que salen.

## Cambios de la revisión

- Las zonas horarias, las monedas y las uniones con sucursales y productos solo las cuidaba la suma
  de control, que se actualiza a mano con cada cambio del generador. Ahora hay pruebas que miran
  lo que las tablas dicen de sí mismas: día y hora local contra el desfase de la sucursal, moneda,
  decimales, signo y precio contra el producto, el total calculado en SQL y las filas del JSON.
- Qué demuestra cada comparación: solo Postgres calcula las respuestas por un camino propio (SQL).
  CSV, Excel, API, S3, Drive y planilla usan la misma cuenta del generador: prueban que los datos
  llegan enteros por cada conector, no que la cuenta esté bien. Ninguna pasa todavía por el motor
  de consultas ni por el de forma.
