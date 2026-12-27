# Datos de prueba: cómo se simula cada fuente

Todos los datos son de una empresa inventada de hogar y ferretería. No se usa nada de ningún
cliente ni de ninguna empresa real. El generador está en `packages/reference-data` (ADR 0152 y
0219): con la misma configuración sale siempre lo mismo, y anuncia de antemano los resultados (filas
por tabla y totales), así que cada fuente se puede comprobar contra ellos.

## Qué trae

- Ventas, devoluciones, productos, clientes, tiendas, empleados, inventario diario, tráfico,
  dotación y presupuesto, en cuatro años.
- Relaciones difíciles: nombres escritos distinto entre tablas, códigos con prefijo, productos sin
  clasificar, tiendas que cambian de cadena, productos que cambian de colección, datos que llegan
  tarde, filas repetidas, nulos.
- Venta en el exterior: cinco sucursales en otras zonas horarias (una con cambio de hora al revés y
  una con media hora de desfase), cuatro monedas inventadas (con 0, 2 y 3 decimales), un tipo de
  cambio que varía cada día y falta los fines de semana, códigos de sucursal mal escritos o que no
  existen y productos que no calzan.

| Tamaño     | Para qué                 | Filas                                |
| ---------- | ------------------------ | ------------------------------------ |
| `chico`    | pruebas automáticas      | unas 100 mil líneas de venta         |
| `mediano`  | medir velocidad en local | 9,7 millones de filas, 1,3 GB        |
| `completo` | medir límites, a pedido  | 44 millones de líneas de venta o más |

`mediano` se cargó entero en un Postgres local en 132 segundos (26-dic-2026, una máquina en la
nube). `completo` se ha generado sin destino, pero todavía no se ha cargado.

## Qué queda simulado hoy (fuentes que Mixto Lab ya sabe leer)

Cada una tiene una prueba automática que lee los datos con el conector de Mixto Lab y compara con los
resultados anunciados. Todo corre en local y cuesta cero.

| Fuente                   | Cómo se simula                           | Qué falta para darlo por real                                                   |
| ------------------------ | ---------------------------------------- | ------------------------------------------------------------------------------- |
| Postgres                 | Postgres de verdad                       | Nada. Vale para Amazon RDS, Aurora y Cloud SQL Postgres, que son el mismo motor |
| CSV subido               | archivos generados                       | Nada                                                                            |
| Excel subido             | libros `.xlsx` generados                 | Abrirlos con Microsoft Excel (se abrieron con LibreOffice)                      |
| API web que entrega JSON | servicio del generador                   | Nada                                                                            |
| Archivo en Amazon S3     | S3 de mentira escrito en el repo         | Una prueba contra S3 real                                                       |
| Archivo en Google Drive  | Drive de mentira escrito en el repo      | Una prueba contra Drive real                                                    |
| Planilla de Google       | Planillas de mentira escritas en el repo | Una prueba contra una planilla real                                             |

Los tres de mentira los escribimos nosotros leyendo la documentación pública. Comprueban que Mixto Lab
lee bien lo que creemos que el servicio entrega, no lo que entrega de verdad.

El enlace a un archivo (la tercera forma del archivo remoto) no tiene su prueba propia con estos
datos; la forma de leer es la misma.

## Lo que no queda simulado

| Fuente                       | ¿Hay conector? | ¿Cómo se probaría?                                                                              | Costo                                                                                                                                        |
| ---------------------------- | -------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| BigQuery                     | Sí             | Solo de verdad en la nube (ver abajo)                                                           | Cero con el modo de prueba sin tarjeta: 10 GiB y 1 TiB de consultas al mes, tablas que vencen a los 60 días. Pagando, US$ 6,25 por TiB leído |
| MySQL, MariaDB               | No             | Imagen oficial en local                                                                         | Cero                                                                                                                                         |
| SQL Server                   | No             | Edición Developer en local (solo desarrollo y pruebas)                                          | Cero                                                                                                                                         |
| MongoDB                      | No             | Servidor comunitario en local                                                                   | Cero                                                                                                                                         |
| Amazon DynamoDB              | No             | DynamoDB local, de Amazon                                                                       | Cero                                                                                                                                         |
| Amazon Redshift              | No             | No hay emulador oficial. Redshift Serverless en la nube                                         | US$ 0,375 por RPU y hora, mínimo 4 RPU (US$ 1,50 por hora de uso); US$ 300 de crédito por 90 días la primera vez                             |
| Amazon Athena                | No             | En la nube. Los emuladores de terceros cambiaron sus condiciones en 2026                        | US$ 5 por TB leído, mínimo 10 MB por consulta: centavos con estos datos                                                                      |
| Spanner, Firestore, Bigtable | No             | Emuladores oficiales de Google                                                                  | Cero                                                                                                                                         |
| Archivos JSON                | No             | El generador ya los escribe (una fila por línea). Hoy Mixto Lab solo lee JSON desde una API web | Cero                                                                                                                                         |

Para MySQL, SQL Server, MongoDB y compañía no se construyó carga: se hace junto con su conector,
que es una tarea aparte del plan.

### BigQuery

Google no publica un emulador. Se probó el comunitario más usado
(`goccy/bigquery-emulator`, versión 0.8.1) el 26-dic-2026: acepta las tablas y los datos, pero se
cae (error 500) en el "ensayo" de una consulta. El conector de Mixto Lab hace ese ensayo antes de
cada consulta, para no lanzar nada que no sea de lectura ni pase el tope de bytes, así que con el
emulador no funciona. La suite del conector sigue usando la bodega de mentira del repo, que solo
entiende consultas muy simples.

Para probarlo de verdad hace falta un proyecto de Google en modo de prueba y una cuenta de
servicio de solo lectura. No se ha comprobado que el modo de prueba alcance para todo lo que hace
el conector.

## Cómo generar y cargar

```sh
cat > referencia.json <<'JSON'
{"schemaVersion":1,"seed":"referencia","from":"2022-11-01","cutoff":"2026-11-01T18:30:00Z",
 "clock":{"offsetMinutes":60},"currencyDecimals":2,"size":"chico"}
JSON
pnpm --filter @mixto/reference-data generate csv  --config referencia.json --salida datos-csv
pnpm --filter @mixto/reference-data generate xlsx --config referencia.json --salida datos-excel
pnpm --filter @mixto/reference-data generate json --config referencia.json --salida datos-json
REFERENCE_DATA_DATABASE_URL=postgres://… pnpm --filter @mixto/reference-data generate postgres --config referencia.json --esquema referencia
REFERENCE_DATA_API_TOKEN=… pnpm --filter @mixto/reference-data generate api --config referencia.json --puerto 4321 --tablas trafico,presupuestos,pedidos_exterior
```

Cada carpeta lleva un `manifest.json` con los resultados esperados. Con `--tablas a,b` se escriben
solo esas; hace falta con Excel en `mediano` o más, porque una hoja admite poco más de un millón de
filas.

## Fuentes de los precios (consultadas el 26-dic-2026)

- BigQuery: <https://cloud.google.com/bigquery/pricing> y
  <https://docs.cloud.google.com/bigquery/docs/sandbox>
- Redshift: <https://aws.amazon.com/redshift/pricing/>
- Athena: <https://aws.amazon.com/athena/pricing/>
- Planillas de Google (sin costo, 300 lecturas por minuto y proyecto):
  <https://developers.google.com/workspace/sheets/api/limits>
- DynamoDB local:
  <https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamoDBLocal.html>
