# 0030. Analizador de la consulta: parámetros, bloques opcionales y variables de contexto

Fecha: 2026-11-18. Estado: construida y revisada en frío en otra sesión el mismo día, con el
modelo revisor del plan; lo que cambió la revisión está en "Cambios de la revisión". Tarea 8 de
F1. Lo marcado como propuesta no estaba pedido.

Lo pedido: un analizador que lee el texto de una consulta con parámetros `{{nombre}}`, bloques
opcionales `[[ ... ]]` y variables de contexto que pone el servidor (`{{user.email}}`,
`{{user.groups}}`, `{{workspace.timezone}}`, `{{now}}`), y arma la consulta para la fuente con
los valores aparte del texto. Queda terminada cuando las pruebas con la lista de entradas
maliciosas están en verde.

## Decisión

**Un paquete nuevo, `@mixto/query`** (propuesta). Es el motor de consultas: esta tarea pone el
analizador y la tarea 9 le suma la ejecución. Usa `@mixto/core` y `@mixto/connectors`, y no lo
importa nadie más que la app. Cuatro pasos, cada uno con su error:

1. `parseTemplate(texto, dialecto)`: lee el texto y encuentra marcas y bloques.
2. `checkTemplate(leído, declaraciones)`: cada parámetro que nombra el texto está declarado y
   se usa como corresponde a su tipo.
3. `resolveParameters(declaraciones, valores, contexto)`: revisa los valores que manda quien
   pregunta y los deja en la forma única de su tipo común.
4. `compileQuery(...)`: el texto final, con una marca del dialecto por valor, y la lista de
   valores en el orden de sus marcas.

`prepareQuery` corre los cuatro en orden y devuelve además la forma estable de los valores y
de las variables de contexto usadas, para la llave de caché (tarea 10) y la huella del
historial (tarea 9).

### Lo que se escribe en la consulta

- `{{nombre}}`: un parámetro. El nombre es `[a-z][a-z0-9_]{0,62}`, y puede llevar espacios
  dentro de las llaves (`{{ nombre }}`). Un rango de fechas se usa por sus dos extremos,
  `{{nombre.from}}` y `{{nombre.to}}`, los dos incluidos.
- `{{user.email}}`, `{{user.groups}}`, `{{workspace.timezone}}`, `{{now}}`: las variables de
  contexto. `user`, `workspace` y `now` no pueden ser nombre de parámetro: `{{user}}` o
  `{{user.otra}}` son un error, y quien pregunta no puede mandarlas como valor.
- `[[ ... ]]`: un bloque opcional. Entra entero solo si todos sus parámetros tienen valor; si
  no, queda fuera entero. Nombra al menos un parámetro (las variables de contexto no cuentan),
  y no va dentro de otro.
- Nada de esto se busca dentro de un texto entre comillas, de un nombre citado ni de un
  comentario. Un parámetro entre comillas (`'{{nombre}}'`) es un error, porque el valor nunca
  se pega en el texto.
- Una marca de la fuente escrita a mano fuera de comillas (`?`, `$1`, `@p1`, según el
  dialecto) es un error: el motor numera las marcas y una escrita a mano tomaría el valor de
  otro parámetro (propuesta).

Cada problema del texto sale con su código, línea y columna (`invalid_template`), sin repetir
el texto: `too_long`, `too_many_references`, `invalid_text`, `invalid_placeholder`,
`parameter_in_quotes`, `placeholder_in_text`, `unknown_context_variable`, `invalid_reference`,
`nested_block`, `unclosed_block`, `unmatched_block_end`, `empty_block`, `ambiguous_quoting`,
`too_complex`, `unknown_parameter`, `range_needs_part` y `part_not_allowed`.

### Los valores

La declaración de cada parámetro tiene la forma que guarda un conjunto de datos (documento
`dataset-definition` de la tarea 12, acordada con ese hilo). Mientras ese PR no llegó a `main`,
`@mixto/query` llevó una copia del tipo. Desde el arreglo (2026-11-19) usa el de
`core`, `DatasetParameter`, y también sus listas de fechas y rangos relativos: no le queda copia.

| Tipo declarado | Viaja como                                     |
| -------------- | ---------------------------------------------- |
| `text`         | `text`                                         |
| `number`       | `decimal`, o `integer` si se declaró entero    |
| `boolean`      | `boolean`                                      |
| `date`         | `date`                                         |
| `date_range`   | dos `date`, por `.from` y `.to`                |
| `list`         | varios `text` o `decimal`, separados por comas |
| `choice`       | `text`, solo si es una de las opciones         |

Las variables de contexto: `user.email` y `workspace.timezone` como `text`, `user.groups` como
lista de `text` y `now` como `datetime` en UTC.

Reglas:

- Lo que no viene toma su valor por defecto. Lo que viene en `null` queda sin valor aunque
  tenga uno por defecto, para que una página pueda quitar un filtro (propuesta).
- Un obligatorio sin valor, un valor de otro tipo o fuera de su validación cortan la consulta.
  Un valor que no se declaró también corta (propuesta). Todos los problemas salen juntos
  (`invalid_parameters`), cada uno con el nombre del parámetro y su código, nunca con el valor.
- Una lista vacía es lo mismo que sin valor (propuesta).
- Las fechas relativas (hoy, ayer, últimos N días, semana, mes y año en curso, y el período
  anterior de igual largo) se resuelven con el día de hoy en la zona horaria del espacio de
  trabajo; desde ahí todo es aritmética de días, sin horas.
- Los valores van en un objeto llano. Un nombre como `__proto__` o `constructor` es un nombre
  más: si no está declarado, corta.

### El armado

- Una marca por valor, en el estilo del dialecto, con nombres `p1`, `p2`... En una fuente sin
  parámetros (`inline`), el valor lo escribe `literal`, la función de escape del conector, y
  lo que devuelve se revisa (no vacío, sin carácter nulo, sin Unicode roto).
- Un parámetro sin valor fuera de un bloque va como un nulo de su tipo (propuesta). Una lista,
  como varios valores separados por comas, pensada para `in ({{ids}})`. `{{user.groups}}` sin
  grupos va como un nulo de texto (propuesta).
- **Lo que el motor pone o quita no se pega al texto vecino** (propuesta). Cada valor, cada
  `[[`, cada `]]` y cada bloque que no entra queda separado por un espacio de lo que tiene al
  lado, salvo junto a un espacio, una coma o un paréntesis. Sin esto, quitar `[[ ... ]]` de
  `-[[ ... ]]-` deja `--` y comenta el resto de la línea, un `-5` detrás de un `-` también, y
  una `E` delante de un valor cambia cómo la fuente lee las barras invertidas que vienen.
- Tope de 10 000 valores por consulta, contando cada elemento de una lista (`too_many_values`).

### Fuentes sin parámetros: todas las lecturas tienen que coincidir

Con parámetros propios de la fuente, el valor nunca está en el texto: si el analizador leyera
mal una comilla, a lo más la marca queda donde la fuente no la espera y la consulta falla.

En una fuente `inline` no es así. Si el analizador cree que un `{{a}}` está fuera de comillas y
la fuente lo lee dentro de un texto, el valor escrito con `literal` cierra ese texto y sigue como
consulta. Las fuentes no se ponen de acuerdo en cómo se leen comillas y comentarios, y el
dialecto del conector no lo dice todo. Por eso, con `inline`, el texto se lee además con cada
combinación de estas variantes, y si alguna encuentra las marcas en otro lugar, la consulta se
rechaza con `ambiguous_quoting` y la línea y columna donde empiezan a diferir:

- la barra invertida escapa dentro de toda comilla, o solo en `E'...'`;
- `#` abre un comentario de línea;
- `//` abre un comentario de línea;
- `--` abre un comentario solo si lo sigue un espacio o un carácter de control;
- un `\r` suelto termina o no un comentario de línea;
- los comentarios de bloque se anidan;
- lo que va en `/*! ... */` se lee como consulta;
- `$$...$$` y `$etiqueta$...$etiqueta$` son textos;
- `'''...'''` y `"""..."""` son textos;
- `q'[...]'` es un texto con el cierre elegido;
- las comillas invertidas y los corchetes citan aunque el dialecto no los use.

Solo se prueban las variantes que el texto puede cambiar (sin una barra invertida, la primera
no cambia nada), así que una consulta común se lee una o pocas veces. El trabajo tiene tope:
lecturas por caracteres hasta 10 millones; más que eso es `too_complex` (propuesta). El peor
caso que pasa el tope (unos 2 300 caracteres que despiertan todas las variantes, sin
diferencias) tarda menos de un segundo; una consulta sin esas marcas, de cualquier
largo, se lee una sola vez más.

**Un valor no va junto a un texto entre comillas** (propuesta de la revisión). Hay fuentes que
leen dos textos seguidos, separados solo por espacios o saltos de línea, como uno solo, y leen
el segundo con las reglas del primero. Si el primero lleva escapes con barra invertida y el
segundo es un valor escrito por `literal` sin ellos, una barra invertida del valor cierra las
comillas y lo que sigue se lee como consulta. Por eso, con `inline`, una marca que queda
después o antes de un texto entre comillas, sin nada más que espacios y comentarios al medio,
se rechaza con `ambiguous_quoting`. Se mira en cada lectura, y con cada bloque opcional
puesto y quitado.

### Topes

Texto de la consulta: 100 000 caracteres y 1 000 marcas. Un valor de texto: 100 000
caracteres, o menos si la declaración lo dice. Una lista: 100 elementos, o menos. "Últimos N
días": hasta 36 600. Todos son propuesta.

## Propuestas (no estaban pedidas)

- El paquete propio `@mixto/query`, y la forma en cuatro pasos.
- El `null` explícito que quita el valor por defecto; cortar ante un valor no declarado; la
  lista vacía como sin valor; el nulo con tipo fuera de un bloque; `{{user.groups}}` ordenado,
  sin repetir y como nulo si no hay grupos; `{{now}}` al segundo.
- Rechazar las marcas de la fuente escritas a mano.
- La lectura con todas las variantes en fuentes sin parámetros, con su tope de trabajo.
- La separación por espacios de lo que el motor pone o quita.
- Los decimales sin ceros de más a la derecha (`12.50` es `12.5`), para que el mismo valor dé
  la misma llave de caché.
- Los topes y los códigos de cada problema.

## Cambios de la revisión (2026-11-18)

Otra sesión revisó el analizador desde cero, contra los ADR 0022 y 0023 y con textos armados al
azar. Las 199 pruebas pasaban y los dos revisores automáticos del repositorio no marcaron nada.
Lo que sigue se encontró atacándolo; todo quedó con su prueba. Lo marcado como propuesta es de
la revisión y no estaba pedido.

- **Un texto de consulta podía dejar al servidor ocupado unos diez segundos.** La línea y la
  columna de cada problema se calculaban releyendo el texto desde el principio. Un texto de
  100 000 caracteres con un problema en cada uno (solo signos `?`, o solo `{{`) tardaba entre 9
  y 10 segundos, y mientras tanto el servidor no atiende a nadie más. Lo puede mandar cualquiera
  que pueda correr una consulta. Ahora se anota una vez dónde empieza cada línea: los mismos
  textos tardan menos de 200 milisegundos. Con marcas de más (`too_many_references`) se corta
  antes de armar las partes.
- **`//` no estaba entre los comentarios de línea.** Hay fuentes que lo leen así. En una fuente
  sin parámetros, quien deja fuera un filtro con `// and region = {{region}}` habría recibido el
  valor escrito dentro de ese comentario, y un salto de línea dentro del valor lo termina: lo
  que sigue se lee como consulta. Ahora es una variante más y se rechaza por ambigua.
- **`$etiqueta$` solo se reconocía con letras de ASCII.** La etiqueta sigue las reglas de un
  nombre sin comillas, que admite otras letras: `$año$ ... {{a}} ... $año$` pasaba como si el
  parámetro estuviera fuera del texto, en cualquier lectura.
- **Un valor junto a un texto entre comillas** (propuesta). Lo de arriba: en una fuente sin
  parámetros se rechaza. El armado ya separaba con un espacio un valor pegado a una comilla,
  pero a una fuente que junta dos textos seguidos el espacio no la detiene.
- **Dos guiones pegados a una marca** (propuesta). En un dialecto que lee `--` como comentario
  solo si lo sigue un espacio, `--{{a}}` no era comentario al leer, y el espacio que pone el
  motor delante de cada valor lo volvía comentario al armar: el resto de la línea quedaba fuera
  de la consulta, con la marca adentro. Con parámetros aparte la fuente lo rechazaba por
  recibir más valores que marcas, pero la consulta ya no era la que se escribió. Ahora es
  `ambiguous_quoting` en cualquier fuente con ese dialecto, también si lo pegado es `[[` o `]]`.
- **`@P1` pasaba como texto.** Hay fuentes que no distinguen mayúsculas en el nombre de una
  marca: escrita a mano, habría tomado el valor de `@p1`. Ahora se rechaza igual que `@p1`.
- **El error de valores no declarados crecía con lo que mandara quien pregunta**: un nombre por
  cada clave del objeto, sin tope. Ahora nombra los primeros 20, como el del texto.
- Dos conversiones de tipo forzadas en la lectura de un rango relativo se cambiaron por
  comprobaciones.
- **Una prueba con textos armados al azar** (propuesta), con semilla fija: 12 000 textos hechos
  de comillas, comentarios, marcas y bloques. Lo que el analizador acepta se arma con y sin cada
  valor y se vuelve a leer con cada lectura posible: cada valor tiene que quedar fuera de
  comillas y comentarios en todas. Quitando cada arreglo de arriba, falla.

Revisado y sin cambios:

- Las variables de contexto no se pueden pisar: un valor llamado `user`, `user.email` o `now`
  corta por no declarado; un parámetro declarado con esos nombres no se puede escribir en el
  texto (`{{now}}` es siempre la del servidor); y los valores se leen solo de las claves
  propias de un objeto llano.
- `{{x.from}}` y `{{x.to}}` solo valen en un rango, que solo acepta dos fechas que existen.
- `literal` recibe solo valores que pasaron `isCommonValue` con su tipo, y lo que devuelve se
  revisa. El analizador no escribe nombres: cuando la tarea 9 escriba alguno, va con
  `quoteIdentifier`. Los nombres citados se leen con el `identifierEscape` del dialecto.
- `core` no importa a nadie, y `@mixto/query` declara los dos paquetes que usa.

Anotado, sin cambio:

- **El dialecto no dice cómo se leen los textos entre comillas simples.** El analizador lo
  deduce: lee la barra invertida como escape si `identifierEscape` es `backslash`. Hay fuentes
  donde los nombres se escapan repitiendo la comilla y los textos llevan barra invertida. Con
  parámetros aparte no hay riesgo de que un valor cambie la consulta, pero ahí una consulta
  correcta con `'O\'Brien'` antes de una marca se rechaza con `parameter_in_quotes`. Propuesta
  para cuando llegue un conector así: que el dialecto declare el escape de los textos. Cambia
  el contrato del conector (ADR 0022), así que lo decide el equipo.
- Con parámetros aparte, la lectura es solo la del dialecto. Si esa lectura se equivoca y quien
  escribe la consulta pone a mano una marca de la fuente dentro de lo que el analizador cree
  que es un texto, esa marca toma el valor de un parámetro. Lo puede armar solo quien escribe
  la consulta, que ya decide qué se consulta; quien manda los valores no.

## Lo que cuesta

- **La lectura con variantes rechaza consultas que la fuente entendería bien.** Una barra
  invertida dentro de un texto, un `#` o un `$$` en una fuente sin parámetros pueden bastar. El
  error dice dónde, y casi siempre se arregla escribiendo distinto esa parte. Es el precio de
  escribir valores en el texto; con parámetros propios no pasa.
- En una fuente sin parámetros, una consulta larga que trae muchas de esas marcas pasa el tope
  de trabajo y se rechaza (`too_complex`), aunque no sea ambigua.
- **La lista de variantes no es completa.** Cubre las diferencias conocidas entre fuentes. La
  primera defensa sigue siendo `literal`, que la suite de conformidad prueba en cada conector.
- En un dialecto que cita nombres con corchetes, un nombre que empieza con `[` (`[[x]`) no se
  puede escribir: el analizador lo lee como un bloque.
- En cualquier dialecto, dos corchetes seguidos fuera de comillas son un bloque: una lista
  dentro de otra (`[[1, 2], [3, 4]]`) o un índice dentro de otro (`a[b[1]]`) se escriben con un
  espacio al medio (`[ [1, 2], [3, 4] ]`, `a[b[1] ]`).
- En una fuente sin parámetros, un valor no puede ir junto a un texto entre comillas, aunque la
  fuente los junte bien: se escribe con el operador de unir textos.
- En un dialecto con marcas con nombre, `@p1` y sus hermanos quedan reservados para el motor.
- Los espacios que suma el motor cambian un poco el texto final. Si la fuente da un error con
  posición, la posición es del texto final, no del que escribió la persona.
- `{{now}}` cambia a cada segundo: una consulta que lo usa casi nunca se encuentra en caché.

## Para las tareas que siguen

- **Tarea 9 (motor).** Usa `prepareQuery`. El contexto lo arma el servidor en cada consulta:
  el correo de quien pregunta, los nombres de sus grupos en el espacio, la zona horaria y el
  primer día de la semana del espacio, y el instante. La huella del historial sale de
  `normalized`, nunca de los valores. Una fuente `inline` entrega `literal` en su conector.
- **Tarea 10 (caché).** La llave junta la consulta, `normalized` y `context` (las variables
  usadas, con su valor). Con `{{user.email}}` la llave es por persona.
- **Tareas 12 y 13 (conjuntos de datos y editor).** La declaración es la de
  `dataset-definition`; `@mixto/query` usa ese tipo, sin copia. Lo que un
  esquema llano no revisa de la declaración (nombres repetidos, mínimo sobre máximo) se revisa
  al guardar. Un parámetro declarado que el texto no usa no es un error.
- **Cada conector sin parámetros.** `literal` devuelve un solo valor completo: nada que se
  pueda leer como dos cosas, ni que dependa de lo que tenga al lado.

## Cómo se prueba

- `malicious.test.ts` (146 pruebas), la lista de entradas maliciosas: 32 textos hostiles
  (comillas, barras invertidas, comentarios, marcas de parámetro y de bloque, separadores de
  línea Unicode, comillas de ancho completo, textos largos) corren contra las dos fuentes de
  mentira, la que recibe los valores aparte y la que los recibe escritos en el texto, y solo
  traen las filas que se llaman exactamente así. Además: textos con carácter nulo o Unicode
  roto, números y fechas que no lo son, listas enormes, variables de contexto mandadas como
  valor, nombres de objeto (`__proto__`, `constructor`), 21 consultas que una fuente sin
  parámetros podría leer de otra forma, el tope de trabajo, que lo que el motor pone o quita
  no forme otra cosa con el texto vecino en ninguna lectura, y los textos armados al azar.
- `template.test.ts` (15), `compile.test.ts` (20), `parameters.test.ts` (20),
  `dates.test.ts` (14) y `context.test.ts` (5): la lectura, el armado en cada dialecto, cada
  tipo de valor, las fechas relativas con zonas horarias y cambios de hora, y el contexto.

## Cambio de la tarea 26 (ADR 0066, 2026-11-20)

Lo que "Anotado, sin cambio" dejó para el equipo quedó cerrado: el dialecto declara cómo se escapan
los textos entre comillas simples (`stringEscape`), aparte de los nombres. El analizador lee los
textos con eso y los nombres citados con `identifierEscape`. Para los dialectos que escapan igual
textos y nombres nada cambia. El detalle, en el
[ADR 0066](0066-segunda-ronda-del-contrato-del-conector.md).
