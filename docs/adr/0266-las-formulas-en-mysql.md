# 0266. Las fórmulas se calculan en MySQL, y una cuenta que no cabe falla

Fecha: 2026-12-27. Estado: el contrato lo aprobó el equipo el 27-dic-2026. Tarea 23 de F3. Sigue al
[ADR 0228](0228-contrato-del-lenguaje-de-formulas.md) (el lenguaje de fórmulas) y al
[ADR 0233](0233-mysql-y-compatibles.md) (el conector de MySQL).

## Contexto

Una fórmula tiene que dar la misma cifra en la fuente y en el servidor. El contrato suponía que la fuente guarda las
cifras que haga falta. Postgres lo cumple y MySQL no: un número exacto tiene ahí a lo más 65 cifras, 30 de ellas
decimales. Probado contra MySQL 8.4, lo que no cabe no siempre da error:

1. **Un producto pierde decimales sin avisar.** Cuatro números de nueve decimales multiplicados dan cero.
2. **También los pierde uno que sí cabría.** MySQL multiplica en nueve grupos de nueve cifras. Si los dos números ocupan
   más, le saca decimales a cada uno antes de multiplicar.
3. **Un número de más de 35 cifras enteras se cambia por el más grande que cabe** al pasar por una tabla de paso, y
   una consulta con subconsultas las usa donde quiere.

Y una cuarta cosa, que sí da error: MySQL admite 63 `SELECT` uno dentro de otro. Cada cuidado de los de abajo escribe uno o
dos, y una fórmula larga se los puede gastar.

## Decisión

1. **Una cuenta que no cabe hace fallar la consulta. Nunca da otra cifra.** Redondear o recortar sería mostrar un número
   equivocado con cara de bueno.
2. **El dialecto dice hasta dónde es exacto** (`exactNumbers`: cuántas cifras enteras y cuántos decimales). Es opcional: sin
   él, la fuente guarda lo que haga falta, como Postgres, y nada cambia. MySQL declara 35 y 30.
3. **Quien declara ese límite escribe tres operaciones más**: `fits` (el número si cabe, o falla), `multiply` (el producto, o
   falla) y `short_float` (un aproximado, al que se escribe con sus 15 cifras). El manifiesto se rechaza si falta alguna.
4. **`condition` es otra operación opcional**: una columna lógica escrita igual que una comparación. En MySQL una es un
   conjunto de bits y la otra un número, y mezcladas dan un error o un texto raro.
5. **Una plantilla puede medir 2000 caracteres**, no 1200. La de las 15 cifras en MySQL mide 1300.

6. **El dialecto dice cuántos `SELECT` admite uno dentro de otro** (`nestedSelects`, opcional). La fórmula que pide más no se
   manda: responde `formula_not_in_source`, por tamaño. Lo que va alrededor de la fórmula se cuenta con la
   consulta terminada ([ADR 0267](0267-mariadb-resume-en-la-fuente.md), que reemplaza los 13 fijos que se apartaban aquí).

Los puntos 2 a 6 cambian el contrato del conector ([ADR 0228](0228-contrato-del-lenguaje-de-formulas.md)). Todo lo que se
agrega es opcional: ningún conector que ya exista tiene que cambiar.

## Cómo quedó en MySQL

- **Un producto corto se multiplica directo**: con hasta 15 decimales en cada número, lo que MySQL saca son ceros. Uno más
  largo se hace por partes, enteras y decimales, y si entre los dos pasan de 30 decimales, falla.
- **Una suma se mira una vez, al final**, tenga dos partes o cientos: cada parte cabe, así que lo que se pasa a la mitad es
  poco y MySQL todavía lo guarda. Una suma de 240 columnas funciona. Lo que sí se gasta son productos dentro de
  productos: `((x + a) * b - c)` se puede repetir 8 veces.
- **Un aproximado se compara primero por sus 15 cifras escritas como aproximado**, y solo si empatan, por el exacto. El
  exacto de uno muy chico no cabe en 30 decimales, y dos distintos se verían iguales.
- **Las 15 cifras se sacan con enteros exactos**. Ni `POW` ni `LOG10` son exactos ahí.
- Un aproximado mayor que 0 y menor que 1e-29, o de 1e35 para arriba, falla al volverlo exacto.
- **No declara tres operaciones.** `upper` y `lower`: MySQL deja igual algunas letras (la «ß»). `instant_clock`:
  la función que cambia de zona devuelve la hora sin cambiar, callada, si la fecha está fuera de su rango o si el
  servidor no tiene cargadas las zonas. Una fórmula que las pide responde `formula_not_in_source`, como cualquier operación
  que una fuente no declara.

## Lo que ve la persona

Si una cuenta no cabe, el error general de la fuente. No dice que es por el largo del número, porque la única forma de
hacer fallar una fila en MySQL dentro de un `SELECT` es provocar un error de rango, y ese mensaje es el mismo para todo.

## MariaDB queda para después

- **Tiene que resumir en la fuente** (`grouping`), que las fórmulas piden. Lo hace desde el
  [ADR 0267](0267-mariadb-resume-en-la-fuente.md).
- **No tiene con qué guardar un resultado por fila** (`once`): una tabla de paso no puede mirar la fila de afuera. El camino que
  funcionó probando es `JSON_TABLE` con el tipo del valor, que el contrato de hoy no le pasa a la plantilla. Para las 15
  cifras, `SFORMAT` (desde la 10.7) da lo justo en una línea.

## Cuánto tarda

En MySQL 8.4, sobre medio millón de filas, sumando la fórmula:

| Fórmula                   | Tiempo |
| ------------------------- | ------ |
| La columna sola           | 0,2 s  |
| Dividir dos columnas      | 0,3 s  |
| Multiplicar dos columnas  | 1,5 s  |
| Dos productos y una resta | 2,4 s  |
| Dividir y redondear       | 2,9 s  |

Cada producto cuesta unos 2,5 segundos por millón de filas; sin los cuidados, la suma tarda 0,2 s. Es el precio de que la
cifra sea la misma. Queda propuesto que el conector diga el largo de cada columna: con dos columnas que caben de sobra,
el producto se escribiría directo.

## Cómo se comprobó

- La conformidad (`formulas`) corre contra el servidor de verdad, y ahora prueba también lo que no cabe: tiene que fallar.
- Unas 100.000 fórmulas al azar dan lo mismo en MySQL y en el servidor.
- Aparte, productos, sumas, redondeos y comparaciones en el borde de lo que cabe: cada fila da la cifra exacta o falla.
  Esa prueba encontró el punto 2 del contexto, que las fórmulas al azar no habían visto.
- Rotas a propósito, las plantillas y las protecciones hacen fallar alguna prueba.
- **No se probaron Aurora ni Cloud SQL con MySQL.**

## Lo que hereda quien siga

- Hoy **nadie llama a estas fórmulas en MySQL**: el motor del modelo no acepta una fuente cuyo texto redondea los
  aproximados (`textRoundsFloats`), y los widgets sin modelo todavía no tienen fórmulas.
- **Al conectarlas hay que cuidar la suma.** Estas protecciones miran cada fila. Una suma de más de 35 cifras enteras que
  pasa por una tabla de paso también se recorta callada: el total tiene que pasar por `fits` antes de salir del
  resumen.
