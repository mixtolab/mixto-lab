# 0267. MariaDB resume las tablas grandes en la fuente

Fecha: 2026-12-27. Estado: el contrato lo aprobó el equipo el 27-dic-2026. Tarea 23 de F3. Sigue al
[ADR 0226](0226-las-tablas-grandes-se-resumen-en-la-fuente.md) (resumir en la fuente) y al
[ADR 0233](0233-mysql-y-compatibles.md) (el conector de MySQL y MariaDB).

## Contexto

Un gráfico sobre una tabla de MariaDB que no cabe en la aplicación solo decía que no se podía. La razón era que
MariaDB ignora el `order by` de una consulta que va dentro de otra, y resumir numera las filas en ese orden. Después,
para MySQL, se sumó al contrato `losesQueryOrder`: si la consulta pide un orden, lo que depende de él no se
entrega y el widget lo dice. Con eso MariaDB también puede resumir. Hace falta además para que calcule fórmulas.

## Decisión

1. **MariaDB declara `grouping`**, como MySQL: el texto letra por letra (con `utf8mb4_nopad_bin`, que
   distingue mayúsculas, tildes y espacios al final), `textRoundsFloats` y `losesQueryOrder`.
2. **Un dato opcional nuevo en el contrato, `grouping.filteringLosesOrder`.** MariaDB pierde el orden incluso si por
   fuera solo se filtra, y así se aplican los permisos por fila en la primera lectura. Con este dato, si la
   consulta pide un orden, esos permisos los aplica la aplicación al recibir las filas, como antes en MariaDB. MySQL no
   lo declara: [su documentación](https://dev.mysql.com/doc/refman/8.4/en/derived-table-optimization.html) dice que pasa
   el orden hacia afuera en ese caso. Ningún otro conector cambia.
3. **La fila del resto deja fuera los grupos ya contados con un `left join`, no con un `not exists`**, en todas las
   fuentes. Con `not exists`, MariaDB daba otra cifra.

4. **Cuántos `SELECT` admite la base uno dentro de otro se mide en la consulta terminada.** El
   [ADR 0266](0266-las-formulas-en-mysql.md) apartaba 13 fijos para lo que va alrededor de una fórmula: era una
   suposición escrita en el código. Ahora se cuenta el texto entero (lo que escribió el autor, las fórmulas y las capas
   de resumir) contra lo que declara el conector, y si no cabe se rechaza con la causa `too_nested`. Vale para toda
   fuente que lo declare. MariaDB declara `nestedSelects: 63`, igual que MySQL: probado en los dos servidores.

Ninguna de estas reglas pregunta qué base es: el motor solo lee lo que declara el conector.

## Lo que hacía mal MariaDB

MariaDB recuerda lo que respondió una subconsulta para cada valor de la columna de afuera, y busca ese valor con el
orden de la columna, no con el que pide la comparación. En una columna que no distingue mayúsculas, «ab» recibía la
respuesta de «AB»: la fila del resto sumaba grupos que ya estaban contados. Probado en MariaDB 11.4.14; con
`subquery_cache=off` la cifra sale bien.

No se apaga ese ajuste en la sesión: también cambiaría cómo corre la consulta del autor. Se saca la subconsulta, que
arregla la causa y además cuesta lo mismo o menos. Un millón de filas, con dos claves:

| Fuente       | 20 grupos, antes y ahora | 500 grupos, antes y ahora |
| ------------ | ------------------------ | ------------------------- |
| Postgres 17  | 0,23 s y 0,25 s          | 0,28 s y 0,24 s           |
| MySQL 8.4    | 0,37 s y 0,44 s          | 1,04 s y 0,34 s           |
| MariaDB 11.4 | 0,53 s y 0,39 s          | 3,30 s y 0,45 s           |

**Regla para lo que venga:** en MariaDB, una subconsulta que mira una columna de texto de afuera puede dar otra
cifra. Las plantillas de sus fórmulas no pueden llevar ninguna que mire la columna cruda
([ADR 0270](0270-las-formulas-en-mariadb.md)).

## Lo que se supone, y qué pasa si falla

- El orden está escrito en la consulta. Si viene de dentro de una vista no se ve, y salen otras primeras filas (igual
  que en MySQL, ADR 0233).
- Lo que un `with` nombra se cuenta donde está escrito, no donde se usa, y lo que hay dentro de una vista no se ve. Si por
  eso la base cuenta más niveles, la rechaza ella, con su error. No da otra cifra.
- Sin orden pedido, vale cualquiera. MariaDB numera entonces las filas según sus valores: los grupos son los mismos,
  pero con un límite y sin orden los primeros pueden ser otros que con una tabla chica.
- MariaDB 10.2 o más nuevo, que es donde están las funciones de ventana y esa forma de comparar. En uno más viejo la
  consulta falla y el widget da el error de la fuente. Se probó en 11.4.

## Lo que todavía no hace

- Con permisos por fila y un `order by` en la consulta, las filas siguen viajando todas a la aplicación. No se pierde
  ni se muestra nada de más, pero con una tabla grande puede pasar el plazo. Se evita quitando el `order by` de la consulta y ordenando en el
  gráfico.
- Las fórmulas, que van en el [ADR 0270](0270-las-formulas-en-mariadb.md).
- El motor del modelo de datos sigue pidiendo una copia en MySQL y en MariaDB (ADR 0233).

## Cómo se comprobó

- 3.300 formas al azar en MariaDB 11.4, sobre una consulta sin orden, una ordenada y una que une tablas: lo mismo que el
  motor con todas las filas, o dice que no puede. La tabla usa la forma de comparar que trae MariaDB de fábrica, que
  no distingue mayúsculas; con una que sí distingue, la falla del resto no se veía.
- Las mismas pruebas siguen pasando en MySQL y en Postgres.
- Sin `filteringLosesOrder`, la prueba de permisos sobre una consulta ordenada falla.

## Alternativas

- **Forzar el orden con un `limit` enorme dentro de la subconsulta.** Descartada: hoy funciona, pero MariaDB no lo promete.
- **No filtrar en la fuente en ninguna base que declare `losesQueryOrder`.** Descartada: en MySQL traería de vuelta todas
  las filas a la aplicación sin necesidad.
