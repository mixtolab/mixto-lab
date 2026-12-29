# 0279. El catálogo de SQL Server pregunta por tabla

Fecha: 2026-12-28. Estado: propuesta, sin revisar. F1b tarea 3, pendientes. Cambia el
punto 7 del [ADR 0253](0253-sql-server-solo-lectura-y-decimales.md).

## Contexto

Listar una base de 12.000 tablas de 50 columnas tardaba unos 28 s, y la app corta a los 60. El
conector le preguntaba al servidor, por cada una de las 600.000 columnas, si la cuenta la puede leer, y
eso es caro.

## Decisión

1. **Se pregunta por la tabla.** El servidor contesta que una cuenta puede leer una tabla solo si puede
   leer todas sus columnas: con una negada, a ella, a uno de sus roles o a todos, dice que no. Si dice
   que sí, sus columnas van sin preguntar por ninguna.
2. **Columna por columna, solo en las demás que tengan algún permiso de columna anotado.** Sin uno, una
   tabla que no se lee entera no se lee en ninguna parte. Así no se recorren las columnas de cada tabla
   que la cuenta ve y no puede leer. Una cuenta a la que se le negó ver sus permisos no alcanza a ver
   cuáles son: a esa se le pregunta por todas, como antes.
3. **Las columnas se piden en tandas de 1.000 tablas**, y no con todos los números en una sola consulta.

La misma regla vale para el paso «puede leer algo» de la prueba de conexión.

## Cuánto tarda

SQL Server 2022 en un contenedor, 12.000 tablas de 50 columnas, dos lecturas seguidas:

| Cuenta                                      | Antes           | Ahora         |
| ------------------------------------------- | --------------- | ------------- |
| Lee todo (12.000 tablas, 600.000 columnas)  | 28,2 s y 26,3 s | 8,1 s y 7,3 s |
| Ve las 12.000 tablas y solo puede leer tres | 10,7 s          | 0,4 s         |

La última fila vale si en la base hay pocos permisos de columna. El costo crece con los que haya, **aunque sean de
otras cuentas**: con 1.500, de 1,3 a 2,2 s; con 13.500, de 6 a 8 s. Antes, en ese mismo caso, eran de 11 a 13 s.

«Antes», en la segunda fila, es solo la consulta que elige las tablas. De los 8 s que quedan, 5 los toma el
servidor en entregar su propia lista de columnas, sin preguntar nada: revisa por su cuenta cada fila de
`sys.columns`. Eso no se puede evitar leyendo todas las columnas.

## Lo que se supone, y qué pasa si falla

- **Una tabla que se lee entera no tiene columnas negadas.** Lo comprueba una prueba que compara el
  catálogo con lo que contesta el servidor columna por columna, en doce mezclas de permisos dados y negados.
  Si otra versión contestara distinto, el catálogo nombraría una columna que la cuenta no puede leer: el
  servidor rechazaría la consulta que la pida. No se muestra ningún dato.
- **Una cuenta ve los permisos que le tocan**, los suyos y los de sus roles, también de un rol dentro de
  otro, **o se nota que no los ve**: quien administra se lo puede negar, y entonces también le falta su propia
  ficha, o la de su rol. Se midió en SQL Server 2019 y 2022. Si uno se escondiera sin que se note, faltaría en
  la lista la tabla que solo se lee por ese permiso de columna.
- Con miles de tablas que solo se leen en parte, se sigue preguntando por cada columna de esas.

## El aviso de una cuenta que escribe

Dos frases no calzaban con el caso. Ahora el aviso dice que falta quitar un permiso cuando es eso
lo que falta, y solo habla de cambiar de dueña si algo no lo admite. De un esquema de los que vienen con
la base dice que cuenta porque tiene algo dentro, y no nombra `sp_adduser`.

## Alternativas

- **Leer el catálogo por partes en varias conexiones.** Descartada: carga más el servidor del cliente para
  bajar un tiempo que ya cabe en el plazo.
- **Guardar los números de las tablas en una tabla temporal.** Descartada: es escribir, aunque sea en la
  base temporal.
