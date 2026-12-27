# 0226. Las tablas grandes se resumen en la fuente

Fecha: 2026-12-26. Estado: propuesta. Tarea 38 de F2. El dato nuevo del contrato del conector lo
aprobó el equipo el 26-dic-2026.

## Contexto

Un widget sobre un dataset con más filas que el tope de consulta (100.000) no mostraba nada: el
motor corta el resultado y el motor de forma se niega a sumar un resultado cortado, con razón.
Traer todas las filas no es salida: con millones no caben.

## Decisión

1. **Solo cuando no cabe.** El dataset se consulta como siempre. Si el resultado llega cortado, las
   formas que necesitan todas las filas se calculan en la fuente. Lo que cabe no cambia en nada.
2. **Se envuelve la consulta del autor** (`packages/query/src/pushdown.ts`): sus marcas y valores
   quedan como estaban, y por fuera se filtra, agrupa, ordena y corta. Lo único que se le puede
   quitar es su `order by` final, y solo cuando nada mira ese orden y quitarlo no cambia qué filas
   salen (ante un `limit`, `offset`, `fetch`, `top`, `distinct on`, o un parámetro o un paréntesis
   en el orden, se deja: una función escrita ahí puede multiplicar las filas).
3. **El motor de forma sigue mandando** (`source-shape.ts`). La fuente entrega una fila por grupo;
   el orden del texto según el idioma del espacio, los empates, los decimales de un promedio, los
   calculados, la fila del resto y el límite salen del motor, como con todas las filas. Para cortar
   en la fuente solo se usan claves que ordena igual que el motor (números, fechas, horas,
   booleanos); si queda una de texto, vuelven todos los empatados y decide el motor.
4. **Permisos y filtros antes de agrupar.** Las filas que a alguien no le tocan no entran en
   ninguna cuenta, una columna que le llega vacía no se lee y una oculta no se puede nombrar. Las
   políticas de fila valen también sobre una columna vacía u oculta para quien pide. Los
   nombres van citados por el dialecto y los valores viajan como parámetros. El resultado se guarda
   en la caché con la misma llave de permisos que el resto, más lo que se le pidió a la fuente.
5. **El contrato del conector suma un dato opcional**, `dialect.grouping.exactText`: cómo se
   escribe un texto para compararlo letra por letra. Lo declaran Postgres y el almacén de la app,
   así que los archivos subidos y lo que se copia al almacén también se resumen. BigQuery no lo
   declara todavía porque no hay cómo probarlo aquí.
6. **Lo que la fuente no puede hacer igual se rechaza**, con el problema `truncated_input` y una
   causa en `details.cause`. Nunca se entrega un número parecido.

| Causa                   | Cuándo                                                                |
| ----------------------- | --------------------------------------------------------------------- |
| `source_cannot_group`   | La fuente no declara `grouping`                                       |
| `too_many_groups`       | Hay más grupos que el tope y la forma no pide un límite               |
| `too_many_ties`         | Los primeros empatan en más grupos que el tope                        |
| `order_not_in_source`   | El corte dependería de ordenar por texto, que la fuente hace distinto |
| `filter_not_in_source`  | Rango sobre texto, o fecha y hora de la que no se sabe si es instante |
| `measure_not_in_source` | Menor o mayor de texto o booleano; cuentas sobre JSON                 |
| `too_nested`            | Más `SELECT` uno dentro de otro que los que admite la fuente          |
| `rest_not_in_source`    | Resto con claves de decimales aproximados o binarios, o demasiadas    |

## El permiso por fila, desde la primera lectura

A quien tiene permiso por fila, la primera lectura también se filtra en la fuente, haya o no que
resumir: si no, viajaban a la app todas las filas para descartar casi todas.

- La puerta de acceso sigue mirando cada fila que llega (ADR 0032). El filtro de la fuente solo
  ahorra viaje: si dejara pasar una fila de más, la puerta la saca igual.
- Lo que no puede pasar es que deje fuera una que la puerta admitiría. Por eso se escribe igual que
  al agrupar (texto letra por letra, número por su valor), y primero se piden las columnas sin
  filas: si una columna de la política falta, está repetida o es de otro tipo, no se filtra en la
  fuente y la puerta lo explica como siempre.
- Un número de la política se compara leído por su texto, como en la puerta: un `oid` llega como
  número y la fuente no sabe restarlo ni compararlo con uno.
- Un nulo se reconoce con `num_nulls`, no con `is null`: `is null` da cierto también para un tipo
  compuesto con todos sus campos vacíos, que el conector entrega como el texto `(,)`.
- La consulta del autor va entera, con su `order by`. No toda consulta puede ir dentro de otra (un
  `show`, o dos columnas con el mismo nombre en MySQL): si al pedir las columnas la fuente dice que
  no la entiende, se lee como está y la puerta filtra cada fila, como antes de este filtro.
- La estimación y el aviso de lectura grande (ADR 0090) se hacen sobre la consulta sin filtrar,
  como antes; solo después va la consulta filtrada.
- No se hace en una fuente que lanza trabajos ni en una que no declara `grouping`.

## Lo que se supone, y qué pasa si falla

- La fuente numera las filas de la subconsulta en el orden de la consulta. Postgres lo hace. MySQL
  no siempre, y por eso declara `losesQueryOrder` (ADR 0233): si la consulta pide un orden, no se da
  nada que dependa de él. Una fuente que no lo siguiera y no lo declarara entregaría otras primeras
  filas, u otro orden de los grupos.
- Una forma puede necesitar más de una consulta (grupos, resto, totales de una parte). Si la tabla
  cambia entre ellas, el resto o la parte pueden no cuadrar con los primeros por lo que entró en
  ese instante. No se guarda nada mal y la siguiente actualización lo corrige. Hacerlas sobre una
  misma foto de la base pediría otro cambio del contrato del conector.
- Las sumas y promedios de decimales aproximados (`float`) pueden diferir en el último dígito,
  porque la fuente suma en otro orden. Al cortar por una de esas cifras, dos grupos que difieren
  solo ahí pueden quedar en otro orden, o entrar uno por el otro en el borde del límite. Lo mismo
  con promedios de enteros enormes, de los que Postgres guarda menos decimales que el motor.
- La fuente redondea los promedios (MySQL, a cuatro decimales más que la columna). Redondear junta
  valores distintos pero no los invierte: al cortar por un promedio no se desempata ahí, salen todos
  los empatados y decide el motor. Si son más que el tope, el widget dice que no puede.
- Una clave `numeric` sin escala fija puede mostrar el mismo número con otra cantidad de ceros.
- Al filtrar por permiso, la fuente respeta el orden de la subconsulta. Postgres y MySQL lo hacen.
  MariaDB no, y declara `filteringLosesOrder` ([ADR 0267](0267-mariadb-resume-en-la-fuente.md)): si la
  consulta pide un orden, filtra la app. Una que no lo declarara mostraría las filas en otro orden.

## Lo que todavía no hace

- En una fuente que no declara `grouping`, a quien tiene permiso por fila le siguen llegando a la
  app todas las filas para filtrarlas ahí.
- En una base que no guarda en UTF-8, un valor de un atributo con una letra que la base no puede
  escribir hace fallar la consulta filtrada (antes solo no coincidía). No muestra nada de más.
- Con una fuente lenta, cada forma corta por tiempo por separado y van en fila: varios widgets del
  mismo dataset suman sus esperas.

## Cuánto tarda

El [ADR 0265](0265-las-tablas-grandes-usan-el-indice-de-la-fecha.md) cambió cómo se escriben los filtros para que la
fuente use sus índices. Lo de abajo es de antes.

Postgres local de 4 núcleos, 4,1 millones de filas, consulta del autor con su `order by`:

| Forma                                            | De punta a punta |
| ------------------------------------------------ | ---------------- |
| 12 grupos ordenados                              | 3,6 s            |
| 12 grupos sin orden pedido                       | 6,0 s            |
| Los 10 primeros de 50.000, con la fila del resto | 6,4 s            |
| Primeros 5 a 50 por dos claves, con el resto     | 4,3 a 4,7 s      |

Incluye la primera lectura hasta el tope, que la caché del dataset comparte. Quitar el `order by`
del autor cuando nadie lo mira baja la consulta agrupada de 3,1 s a 0,6 s con el mismo resultado.
Sin orden pedido en la forma se conserva, porque decide en qué orden salen los grupos.

## Alternativas

- **Traer todo por partes y sumar en la app.** Descartada: con millones de filas tarda y ocupa lo
  que no hay.
- **Ordenar y desempatar todo en la fuente.** Descartada: el texto se ordena distinto y los números
  en pantalla dependerían de la fuente.
- **Que el autor escriba la consulta ya agrupada.** Sigue siendo posible, pero obliga a un dataset
  por widget.
