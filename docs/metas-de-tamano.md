# Metas de tamaño

F0, tarea 17. Fecha: 2026-11-17. Estado: hipótesis.

Mixto Lab se instala en los servidores de cada cliente, y no todos los clientes son del mismo
tamaño. Estas tres tallas fijan contra qué se mide la escala en todas las fases. Son
**hipótesis**: nadie las ha medido todavía. Cada fase mide contra ellas en su cierre y las
corrige con lo que midió.

No son límites. La app no se niega a pasar de ellas; los topes que cortan una consulta (filas,
bytes, tiempo) son configuración de cada instalación. Una meta dice "con esto tiene que andar
bien"; un tope dice "esto no se deja pasar".

## Las tres tallas

| Medida                  | Chica   | Mediana   | Grande    |
| ----------------------- | ------- | --------- | --------- |
| Personas a la vez       | 10      | 100       | 500       |
| Páginas                 | 50      | 500       | 5 000     |
| Filas por consulta      | 100 000 | 1 000 000 | 5 000 000 |
| Programaciones por hora | 60      | 600       | 3 000     |
| Almacén propio (GB)     | 5       | 50        | 500       |

Los mismos números viven en `packages/core/src/size-targets.ts`, para que las pruebas de carga
los lean de ahí. Una prueba falla si esta tabla y ese archivo no dicen lo mismo.

## Qué cuenta cada medida

- **Personas a la vez.** Personas usando la app en el mismo minuto: abriendo páginas, filtrando,
  exportando o preguntándole al agente. No es el total de cuentas, que suele ser varias veces
  mayor.
- **Páginas.** Páginas publicadas en toda la instalación, sumando sus espacios de trabajo. Pesa
  en la navegación, la búsqueda, el permiso por página y la pantalla de uso.
- **Filas por consulta.** Filas que una sola consulta trae al motor y guarda en caché. A la
  pantalla llega menos: la grilla pagina y los gráficos agregan.
- **Programaciones por hora.** Refrescos de datos, alertas y envíos que corren en una hora, con
  el latido y la limpieza aparte. Pesa en la cola de tareas y en el programador de la
  instalación.
- **Almacén propio (GB).** Lo que la app guarda por su cuenta: resultados materializados y
  archivos cargados. No cuenta las fuentes del cliente, que viven en sus propias bases.

## A quién le calza cada talla

Ejemplos inventados para ubicarse, no clientes.

| Talla   | Cómo se ve                                                    | Máquinas que se suponen                                                              |
| ------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Chica   | Un equipo de análisis o una empresa chica; unas pocas fuentes | Una instancia de 2 GB de memoria y Postgres en la misma máquina                      |
| Mediana | Varias áreas de una empresa, cada una con su espacio          | Dos instancias de 4 GB y un Postgres aparte de 4 núcleos y 16 GB                     |
| Grande  | Toda una empresa con muchas sucursales o filiales             | Cuatro o más instancias de 4 GB, caché compartida y un Postgres de 8 núcleos y 32 GB |

Las máquinas son las mínimas con que la talla debe andar bien, y también son hipótesis. La guía
de instalación (tarea 16) parte de ellas.

## La memoria de una instancia

Lo que la app puede ocupar en una instancia de cada talla, los hilos que calculan las formas de
las páginas con su tope de memoria y lo que pueden ocupar las filas de los pedidos de formas en
curso ([ADR 0175](adr/0175-las-formas-corren-en-hilos.md)). Los hilos, su tope y las filas son los
valores de fábrica de `SHAPE_WORKERS`, `SHAPE_WORKER_MEMORY_MB` y `SHAPE_ROWS_MB` cuando la
instalación dice su talla en `INSTALLATION_SIZE`.

| Memoria                             | Chica | Mediana | Grande |
| ----------------------------------- | ----- | ------- | ------ |
| Memoria de la app (MiB)             | 1152  | 3072    | 3072   |
| Hilos de formas                     | 1     | 2       | 2      |
| Memoria de cada hilo (MiB)          | 256   | 1024    | 1024   |
| Filas de los pedidos en curso (MiB) | 96    | 768     | 768    |

- **Memoria de la app.** Es una hipótesis, como las tallas. En la chica, 1.152 MiB de la máquina
  de 2 GB, y los otros 896 para Postgres y el sistema, que corren en la misma máquina. El lado de
  Postgres no se midió: se corrige en la medición de cierre de F2. Antes era la mitad (1.024); la
  cuarta ronda del ADR 0175 midió que, con la forma más pesada de fábrica, la app no cabía en ella.
  En la mediana y la grande, la instancia de 4 GB menos 1 GiB para el sistema (Postgres va aparte).
- **De esa memoria, 256 MiB son del servidor de la app sin formas** (`APP_SERVER_MEMORY_MB`):
  medido, 170 MiB recién arrancado y 196 MiB después de servir páginas, redondeado hacia arriba.
  El resto es para las formas.
- **Los hilos, su tope y las filas en curso** son los que dejan a la forma más pesada que el
  documento admite, sobre el resultado más grande de fábrica, en todos los hilos a la vez y con la
  cola llena, dentro de lo que queda para las formas. Cada pedido en curso pesa lo más entre lo que
  ocupan sus filas en la memoria del proceso (`resultMemoryBytes`, `@mixto/query`, un techo) y la
  tabla por columnas en que viajan al hilo (`packedWeight`); el resultado más grande de fábrica pesa
  90 MiB así. Lo mide `pnpm exec tsx packages/query/src/measure/shape-measure.ts <zona> --hilo
  --talla=<talla> --relleno=430 --cola`, y `shape-measure.test.ts` falla si se pasa.
- **La forma más pesada usaba unas 15 veces lo que pesan sus filas** (unos 50 MiB de filas en JSON
  llevaban al proceso a unos 765 MiB). Desde el ADR 0189 el motor trabaja por columnas y las filas
  viajan al hilo en una tabla por columnas: el peor caso necesita 136 MiB de hilo (184 con textos
  todos distintos) en vez de 312, y el hilo de la chica bajó de 384 a 256 MiB. Con la cola llena, la
  chica suma 568 a 600 MiB (11,4 a 12 veces), y 630 a 638 con textos todos distintos. Lo que queda es
  sobre todo leer las filas ([ADR 0189](adr/0189-el-motor-de-forma-trabaja-por-columnas.md)). Los
  1.152 MiB de la app se sostienen; bajarlos a 1.024 se decide después de medir con la máquina
  cargada.

Los mismos números viven en `SIZE_MACHINES` y `APP_SERVER_MEMORY_MB`
(`packages/core/src/size-targets.ts`). Una prueba falla si esta tabla y ese archivo no dicen lo
mismo.

## Cómo se usan

1. Cada fase, en su tarea de cierre (la de "medición contra la vara"), corre las medidas que le
   tocan en la talla que corresponde y anota el resultado en el registro de abajo.
2. Si lo medido queda lejos de la meta, se corrige: o se mejora la app dentro de la fase, o se
   cambia la meta con su motivo. Cambiar una meta es cambiar este archivo y
   `size-targets.ts` en el mismo cambio.
3. Una prueba de carga usa los números de `size-targets.ts`, nunca los escribe de nuevo.

Qué fase mide primero cada medida:

| Medida                  | Primera medición                                    | Por qué ahí                                                  |
| ----------------------- | --------------------------------------------------- | ------------------------------------------------------------ |
| Personas a la vez       | F1, tarea 24 (carga del motor), con la talla grande | Es la primera vez que muchas personas piden datos a la vez   |
| Filas por consulta      | F1, tareas 17 y 21                                  | Llega el motor, la caché y la carga de archivos grandes      |
| Almacén propio          | F1, tareas 16 y 21                                  | Llega el almacén de materialización                          |
| Páginas                 | F3, al cierre                                       | Llegan el constructor, la navegación y el permiso por página |
| Programaciones por hora | F4, al cierre                                       | Llegan los refrescos, las alertas y los envíos programados   |

## Registro de mediciones

Cada fila es una medición real, con la fecha y dónde se midió. Vacío hasta el cierre de F1.

| Fecha | Fase | Talla | Medida | Meta | Medido | Notas |
| ----- | ---- | ----- | ------ | ---- | ------ | ----- |
