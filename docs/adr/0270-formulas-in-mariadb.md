# 0270. Las fórmulas se calculan en MariaDB

Fecha: 2026-12-27. Estado: aprobada. Tarea 23 de F3. Sigue al [ADR 0266](0266-formulas-in-mysql.md) (las fórmulas en
MySQL) y al [ADR 0267](0267-mariadb-summarizes-at-the-source.md) (MariaDB resume en la fuente). El dato nuevo del contrato
lo aprobó el equipo el 27-dic-2026.

## Contexto

Una fórmula escrita para la fuente nombra lo que usa más de una vez, para calcularlo una sola vez por fila (`once`). En
las demás bases es una tabla de paso que mira la fila de afuera. MariaDB no deja que una tabla de paso la mire. Lo único
que puede es `JSON_TABLE`, y ahí hay que escribir de qué tipo es cada valor. El contrato no se lo decía a la plantilla.

## Decisión

1. **Un dato opcional nuevo en el contrato, `valueTypes`**: el tipo de columna que guarda cada valor de una fórmula
   (entero, exacto, aproximado, lógico, texto, fecha y fecha con hora). La plantilla `once` puede escribirlo con `{3}`.
   Van juntos: el manifiesto se rechaza si está uno y falta el otro. Ningún conector que ya exista cambia.
2. **Una plantilla puede llevar llaves dentro de un texto entre comillas** (`'{:.14e}'`), pero no un hueco. Es solo para la
   revisión del manifiesto.
3. **MariaDB declara `formulas`**, con las mismas operaciones que MySQL. Casi todas se escriben igual y están una sola
   vez en el código.
4. **MariaDB promete 27 cifras enteras y 30 decimales** (`exactNumbers`). Guarda 65 cifras y hasta 38 decimales, y una
   columna puede tenerlos todos: con 38 decimales quedan 27 cifras enteras. Lo que no cabe hace fallar la
   consulta, como en MySQL.
5. **El conector le pregunta al servidor si calcula bien antes de la primera fórmula** (`formula-check.ts`). Hay versiones
   de MariaDB que dan otra cifra sin avisar. En una de esas la fórmula falla con el motivo, y lo demás funciona igual.

El que escribe la fórmula no pregunta qué base es: usa el tipo si el conector lo dice. Con `valueTypes`, un aproximado que se
nombra pasa antes a precisión doble.

## Lo que hace distinto MariaDB

- **Dos funciones se equivocan con un vacío.** `SFORMAT` de un número vacío da cero, y `REPLACE` devuelve el texto si no
  encontró qué cambiar, aunque el reemplazo esté vacío. Las dos plantillas miran antes si hay valor. Lo encontraron las
  fórmulas al azar.
- **Las 15 cifras de un aproximado salen en una línea** con `SFORMAT`, que redondea el empate a la cifra par. En MySQL
  la misma cuenta mide 1300 letras.
- **Un texto muy largo no cabe en el JSON.** Pasa si, escrito ahí, mide más que lo que el servidor deja mandar de una
  vez (`max_allowed_packet`, 16 MB de fábrica). MariaDB daría vacío sin avisar. La plantilla hace que falle.
- **Recuerda lo que respondió una subconsulta y lo busca como compara la columna de afuera** (ADR 0267). La regla de ese
  ADR era que las plantillas no llevaran ninguna subconsulta que mire una columna de texto, y `once` es una. Se cumple
  de otra forma: **una fórmula nunca mira la columna cruda**. La lee ya convertida al texto que compara letra
  por letra (`exactText`), y así «ab» y «AB» son dos valores distintos también para lo que MariaDB recuerda. Con la columna
  cruda, una prueba da 30 filas en vez de 10; con la convertida, 10. Esa prueba queda.
- **Una columna `FLOAT` entra al JSON con las cifras con que se muestra, no con el número que es**: 0,1 en vez de
  0,100000001490116. Así `IFEMPTY([a], [b]) = [a]` daba falso. Lo arregla pasarla antes a precisión doble. Lo encontró la
  revisión: los datos de prueba no tenían ninguna.
- **Bajo 1e-24 un aproximado pierde cifras al pasar a exacto**, porque los decimales son 38. En MySQL pasa más arriba.

## Las versiones que calculan mal

Lo encontró también la revisión. Cada fórmula que nombra un valor depende de que `JSON_TABLE` mire bien la fila de afuera:

| Versiones probadas                                                                 | Qué hacen                                                 |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------- |
| 10.7.8, 10.10.7, 10.11.2, 10.11.8, 11.0.6, 11.4.2                                  | Dan a todas las filas lo de la primera                    |
| 10.11.9, 11.1.6, 11.2.5, 11.4.3, 11.5.2                                            | Ponen una barra de más antes de cada barra y cada comilla |
| 10.6.18                                                                            | No tiene `SFORMAT`                                        |
| 10.11.10, 10.11.20, 11.2.6, 11.4.4, 11.4.14, 11.6.2, 11.7.2, 11.8.10, 12.0.2, 12.3 | Bien                                                      |

No se guarda esa lista en el código: envejece, y no dice nada de una versión que nadie probó. La primera vez que una
conexión recibe una fórmula que nombra un valor, el conector corre una consulta con valores conocidos (textos con barras,
comillas y mayúsculas, un número de 65 cifras, un aproximado, una fecha), con las mismas plantillas y los mismos ajustes de la
sesión. Todo tiene que volver igual. Tarda de 1 a 4 milésimas y separa las 22 versiones como la tabla. Una conexión nueva
pregunta de nuevo, porque el servidor puede haber cambiado.

La fórmula se reconoce por el texto con que empieza la plantilla `once`, que es una constante. Una que no nombra nada no
pasa por ahí y corre en cualquier versión.

## Lo que no declara

`upper`, `lower` e `instant_clock`, por lo mismo que MySQL: deja igual algunas letras (la «ß»), y la función que cambia de
zona devuelve la hora sin cambiar si la fecha queda fuera de su rango.

## Cuánto tarda

En MariaDB 11.4, sobre medio millón de filas, sumando la fórmula:

| Fórmula                   | Tiempo |
| ------------------------- | ------ |
| La columna sola           | 0,2 s  |
| Dividir dos columnas      | 0,4 s  |
| Multiplicar dos columnas  | 2,9 s  |
| Dos productos y una resta | 4,8 s  |
| Dividir y redondear       | 1,9 s  |

Un producto cuesta cerca del doble que en MySQL. Es el precio de pasar cada valor por el JSON.

## Lo que se supone, y qué pasa si falla

- **Que la revisión del servidor alcanza.** Cubre las dos fallas que se conocen. Una versión con otra falla distinta, que no
  toque esos valores, daría otra cifra. Lo acota la conformidad, que corre contra el último parche de la 11.4.
- **Una columna `FLOAT`** llega a la cuenta como la guarda la base, no como la muestra el conector: 1,1 es
  1,10000002384186. Pasa igual en MySQL y ya lo decía el [ADR 0233](0233-mysql-and-compatible-databases.md). Hay que resolverlo al
  conectar los widgets.

## Cómo se comprobó

- La conformidad (`formulas`) corre ahora contra los dos servidores.
- Unas 65.000 fórmulas al azar en MariaDB 11.4, 7.700 en 10.11 y 7.700 en 11.8: ninguna diferencia con el servidor.
- Los bordes (números que llenan la columna, 38 decimales, aproximados que al redondear ya no caben) dan la cifra
  exacta o fallan, en los dos servidores.
- Las fórmulas agrupadas y con permisos por fila corren ahora también en MySQL y MariaDB, sobre columnas que no distinguen
  mayúsculas.
- Las pruebas de fórmulas y la conformidad pasan enteras en las versiones de la última fila de la tabla. En las demás, la
  fórmula no corre.
- Rotas a propósito, las plantillas hacen fallar alguna prueba.

## Lo que sigue igual

Nadie llama todavía a estas fórmulas en MySQL ni en MariaDB: las usarán los widgets sin modelo. Al conectarlas hay
que cuidar la suma, como dice el ADR 0266.

## Alternativas

- **Pedir una versión mínima.** Descartada: las dos fallas se arreglaron en parches distintos de cada línea (10.11.10, 11.2.6,
  11.4.4), así que sería una lista, y habría que mantenerla.
- **Obligar a la base a calcular la subconsulta en cada fila** (con `RAND()` adentro). Descartada: arregla la primera falla y
  no la de las barras.
- **Escribir una plantilla `once` por tipo.** Descartada: serían siete plantillas casi iguales en vez de una y una lista.
- **Apagar lo que MariaDB recuerda (`subquery_cache`).** Descartada en el ADR 0267: cambia cómo corre la consulta del autor.
- **Calcular en capas, una consulta por cada valor que se nombra.** Descartada: calcularía también lo que una condición
  deja fuera, y ahí una cuenta que no cabe haría fallar una fila que no la pedía.
