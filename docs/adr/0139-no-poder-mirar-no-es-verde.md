# 0139. Las comprobaciones de la pasada: no poder mirar no es verde

Fecha: 2026-11-24. Estado: aceptada, revisada. Otro pendiente (carril (a) de la pasada entre F1 y F2),
con otro cambio. Sigue al [ADR 0119](0119-la-compuerta-de-pruebas-desde-main.md). Toca la ruta sensible
`scripts/compuerta/`. El carril va en cuatro partes (K14, K1, K2 y K3); este ADR se completa con
cada una.

## Parte 1: K14 y otro cambio

### El problema

Varias lecturas de la compuerta trataban "no pude leer" como "no hay nada": git con
`tolerar` devolvía una lista vacía de líneas o "el archivo no existe" ante cualquier falla; sin
biome había un aviso y verde; con la configuración de Playwright borrada, los recorridos no se
comparaban; y una lista de pruebas cortada se daba por entera. Al revés, una falla de red de `gh`
al leer la descripción del PR daba rojo como si fuera del PR.

### Decisión

**Una lectura que falla es rojo, con el nombre de lo que no se pudo leer.**

- Git: que un archivo no exista en una revisión lo dice su árbol (`ls-tree`); si el árbol o el
  contenido no se pueden leer, es un error. El diff se pide como texto (`--text`), porque un
  `.gitattributes` del PR (`*.test.ts -diff`) dejaba las reglas de texto sin una sola línea que
  mirar, y con las rutas tomadas al pie de la letra (`--literal-pathspecs`). Las cabeceras del diff
  se reconocen por su lugar y no por cómo empieza la línea.
- Un bloque `compuerta` abierto y sin cerrar es un error.
- Sin biome es rojo.
- La lista de las pruebas de un paquete no vale si vitest sale mal sin decir qué archivo falló, si
  su informe no se puede leer o si sale vacía. Un árbol sin ningún paquete con pruebas es rojo.
- node:test que sale mal sin una prueba fallida en la salida que se alcanzó a leer es rojo.
- La lista de recorridos no vale con errores de carga o si Playwright sale mal. Haber recorridos
  sin `playwright.config.ts` es rojo. Si el PR se queda sin recorridos ni configuración,
  desaparecen todos (se declaran como cualquier recorrido borrado).
- El lanzador le pregunta al árbol de main si trae la compuerta: si git no lo puede leer, corta en
  rojo en vez de decir "main todavía no la trae".

**La descripción del PR se pide hasta 5 veces**, con esperas de 5, 10, 20 y 40 s y un tope de 60 s
por intento (a lo sumo 6 min 15 s). Si ninguna responde, la compuerta no corre nada, sale con **3**
y termina con `RESULTADO DE LA COMPUERTA: NO SE PUDO LEER LA DESCRIPCIÓN DEL PR`: ni verde ni
`ROJO`. Lo mismo con un `--cuerpo` o `--declaracion` que no se puede leer. El control local ya lee
la descripción con su propio reintento (`gh_r`) y para antes de empezar si no puede, así que no
cambia. Es la única llamada a `gh` de la compuerta.

### Qué supone, y qué pasa si falla

- Que toda falla de `gh pr view` merece reintento. Un número de PR que no existe se reintenta igual
  y tarda 75 s en decirlo; no cambia ningún resultado.
- Que vitest y Playwright salen con código distinto de cero cuando su lista queda a medias. Además
  se miran los archivos fallidos del informe y los errores de carga de Playwright.

### Para las tareas que siguen

- `~/.mixto/compuerta.sh` es una copia de `scripts/compuerta/lanzador.sh`, fuera del repo: cuando
  este cambio esté en main hay que copiarla de nuevo. Mientras no se copie, la anterior sigue
  sirviendo, con el hueco del lanzador.
- Una lectura nueva de la compuerta no usa `git(..., { tolerar: true })` salvo que la falla sea una
  respuesta (`esAncestro`), y entra con su prueba de entrada ilegible en
  `scripts/compuerta-lectura.test.mjs`.

## Parte 2: K1

### El problema

Una prueba nueva que también pasa sin el cambio no demuestra nada, y una aserción que compara un
valor consigo mismo pasa siempre. La compuerta ya corría las pruebas nuevas o cambiadas contra el
código de main (paso C), pero solo para dar cifras.

### Decisión

**Una prueba nueva o cambiada que pasa con el código de main se declara** (`igual-con-main: <prueba>`
o, con más de tres en un archivo, `igual-con-main-archivo: <archivo>`). El mensaje trae el archivo y
la línea. Vale para vitest y para node:test (`scripts/` y `deploy/`).

- **Nueva:** su nombre no estaba en main (siguiendo los renombrados de git). La lista de main es la
  de main puro (vitest) o la de la corrida del paso A (node:test).
- **Cambiada:** estaba en main y el PR agregó, dentro de su tramo, una línea que no es vacía ni un
  comentario. La línea de cada prueba la dicen vitest (`--includeTaskLocation`) y, para node:test,
  un reportero propio (`reportero-node.mjs`), porque el TAP no la trae. El tramo va de esa línea a
  la que cierra con la misma sangría y `;`; en un `it.each`, sube hasta donde empieza la tabla. Si no
  se halla el cierre, llega al final del archivo.
- Una prueba de main sin tocar en un archivo cambiado no se marca.
- **C deja de ser informativo.** Lo que no se puede leer (vitest sin informe o con un informe roto,
  node:test sin resultados, un archivo sin ninguna prueba ni falla) es rojo y no se declara. Si la
  corrida contra main pasa su tope o sale mal sin decir qué falló, no se sabe cuáles pasan, pero es
  también lo que hace la prueba de un arreglo de un cuelgue o de un error sin atrapar: se declara por
  archivo (`igual-con-main-archivo`). Un archivo que no carga con main cuenta como "falla con
  main", igual que las pruebas de un paquete que main no tiene. Una prueba de main de la que no se
  sabe la línea se toma por cambiada si el PR tocó su archivo.
- `leerTap` quita el escape de `#` y `\` de los nombres, que el reportero con líneas no pone.

**Una aserción que compara un valor consigo mismo se declara** (`contra-si-misma: <archivo>`), y el
mensaje trae cada archivo y línea: `expect(x).toBe(x)` (también `toEqual`, `toStrictEqual` y
`toMatchObject`) y `assert.equal`, `strictEqual`, `deepEqual` y `deepStrictEqual` con los dos
primeros argumentos escritos igual. También una condicional cuya última rama es lo esperado
(`expect(c ? x : a.b).toEqual(a.b)`), que es la forma de otro cambio. Solo las que el PR escribe o toca, en el lado de las pruebas, y
partidas en varias líneas o no. Se puede declarar porque comparar dos llamadas iguales es a veces
una prueba de que el resultado no cambia. El texto se lee con `codigo.mjs`, que tapa cadenas,
plantillas, expresiones regulares y comentarios; si no puede (algo sin cerrar), es rojo con el
archivo y no se declara. Dos literales iguales (`expect(1).toBe(1)`) también cuentan.

### Qué supone, y qué pasa si falla

- Que las pruebas siguen la forma que deja el formato del repo (biome, que la compuerta exige). Con
  otra, el tramo sale más largo y se marca de más.
- Que una prueba que falla con el código de main falla por lo que el PR cambió. Si falla por otra
  cosa (un servicio, el azar), no se marca: se pierde la marca, no se corrompe nada.
- Que el lector de código reconoce bien dónde empieza una expresión regular. Si se equivoca sobre
  algo sin cerrar, es un rojo con el archivo, nunca un verde callado.
- No se ve como cambiada una prueba a la que solo se le quitan líneas (si pierde aserciones, la
  marca `afloja`).
- No se ve un cambio fuera del tramo de la prueba: un ayudante, un `beforeEach`, los datos de un
  `it.each` declarados aparte. Tampoco dos lados iguales en valor y escritos distinto.
- Los recorridos no se corren contra main; el resumen dice cuántos archivos de recorridos quedaron
  sin mirar.

### Para las tareas que siguen

- La regla "tu prueba tiene que fallar sin tu arreglo" sigue en la plantilla: la compuerta compara
  con todo el código de main, no con cada guarda por separado.
- Una prueba que a propósito fija una conducta que ya estaba (una guarda) se declara con esa razón.

## Parte 3: K2

### El problema

Una prueba que espera un rato fijo o mide cuánto tardó algo pasa en la máquina de quien la escribe
y falla en una cargada, o al revés. La compuerta no miraba las esperas, y corría cada prueba solo
con la carga que hubiera en ese momento.

### Decisión

**Una línea de prueba que el PR agrega y que espera o lee el reloj se declara** (`reloj: <archivo>`,
con cada archivo y línea en el mensaje). Del lado de las pruebas: `setTimeout`, `setInterval`,
`waitForTimeout`, `sleep`, `delay`, el import de `node:timers/promises` y el `pg_sleep` del SQL (esperas); `Date.now()`,
`performance.now()`, `process.hrtime`, `process.uptime` y `new Date().getTime()` o `.valueOf()`
(tiempos medidos). Se busca con las cadenas y los comentarios tapados, salvo `pg_sleep`, que va
dentro de una cadena. Un archivo que el lector no puede leer es rojo y no se declara.

No se marcan los topes (`{ timeout: 30_000 }`), las comparaciones (`toBeLessThan`) ni las esperas
con condición (`vi.waitFor`, `expect.poll`): son cientos en main, y marcarlas haría que casi todo PR
declarara algo que no es de esta clase. Un tiempo medido que se compara después se ve por la línea
que lee el reloj.

**Los archivos de prueba nuevos o cambiados, de vitest y de node:test, se corren una vez más con la
máquina cargada**, al final, cuando los demás pasos ya terminaron. Cargada es un proceso de CPU
propio por núcleo (`quemador.mjs`), que es como se han repetido a mano estas pruebas (ADR 0104 y
0114). Corren sobre el árbol del PR con las mismas banderas que en P.

- Una prueba que pasó sin carga y falla con ella se declara (`falla-con-carga: <prueba>` o
  `falla-con-carga-archivo: <archivo>`, esta también para un archivo que con carga no carga). Como
  una falla así puede no repetirse, **su declaración no queda «sin uso» cuando la prueba pasa**:
  basta con que lo que nombra haya corrido con carga. El resumen lo dice. Es una decisión que el
  plan no fijaba.
- Es rojo y no se declara: que la carga no arranque, que un proceso de carga muera antes del final,
  que la corrida no deje informe o salga mal sin decir qué falló, que un archivo no deje ninguna
  prueba o le falten pruebas que sin carga corrieron, y que un paquete pase su tope (ADR 0129).
- Los archivos de un paquete que en P no terminó o no se pudo correr no se corren con carga: ya es
  rojo, y esperarlo de nuevo solo sumaría su tope.
- Los procesos de carga no tienen plazo: viven mientras su entrada siga abierta. La compuerta los
  detiene al terminar o al cortarse, y si muere con `kill -9` el sistema cierra la tubería y
  terminan solos. Solo su arranque tiene un tope (30 s).

### Qué supone, y qué pasa si falla

- Que una prueba que falla solo en la segunda corrida falla por la carga. Si falla porque la primera
  dejó estado, se la nombra "de carga" siendo de estado: igual es un rojo.
- Que un núcleo ocupado por proceso es carga suficiente para que se vea. Una prueba frágil puede
  pasar igual: se pierde la marca, no se corrompe nada. No carga el disco, la red ni la base.
- La carga se la lleva la máquina entera. La compuerta corre dentro del turno
  (`~/.mixto/ci-local.turno`), así que no le quita la máquina a otro trabajo pesado.
- Los recorridos no se corren con carga; el resumen dice cuántos archivos quedaron fuera.
- La regla de texto no ve una espera escrita de otra forma (un ayudante propio con otro nombre, o
  dentro de una cadena que corre en otro proceso, como `node -e`).

### Para las tareas que siguen

- Una espera nueva en una prueba casi siempre se puede cambiar por una condición (`vi.waitFor`,
  `expect.poll`, una barrera) o por un reloj inyectado. La declaración es para lo que no.
- Quedan sin comprobar los plazos y arriendos cortos de reloj real (`leaseMs: 300`).
- `COMPUERTA_QUEMADORES` y `COMPUERTA_QUEMADOR` son para las pruebas de la compuerta: con carga de
  verdad, las de punta a punta le saturarían la máquina a los demás.

## Parte 4: K3

### El problema

Una corrida que deja una base, un rol, una consulta viva, un proceso o un archivo se ve verde, y la
que falla es la siguiente. Y dos corridas que escriben el mismo puerto se pisan.

### Decisión

**Un puerto escrito en una línea de prueba que el PR agrega se declara** (`puerto: <archivo>`, con
cada archivo y línea). El único archivo que puede escribirlos es `apps/web/e2e/env.ts`. Cuenta una
dirección de este equipo con puerto (también dentro de una URL que solo es un dato), `port:` o una
constante `…_PORT` con un número, `listen(N` y `--port N`. El puerto 0 y los calculados no.

**«Sin residuos» es el último paso.** Toma una foto antes de la última corrida (la de los archivos
del PR, con carga) y mira después. Lo que queda se declara por clase (`residuo: <clase>`), y el
mensaje nombra cada cosa. Cada clase dice qué es de esta corrida:

- **procesos:** los que seguían en el grupo de un comando de esa corrida cuando el comando terminó
  (se anotan en ese momento) y que siguen ahí después de la espera;
- **contenedores:** los nuevos que montan, o se levantaron desde, el árbol o la carpeta de la corrida;
- **archivos:** todo lo que `git status` ve en el árbol, que empezó limpio (también lo que escribió
  P; lo ignorado por git no se ve);
- **bases, roles y sesiones:** lo nuevo en `TEST_DATABASE_URL` y `TEST_PG17_URL` (una sesión cuenta
  si está haciendo algo). Se miran si algún `package.json` de main declara `pg`.

A lo que se está cerrando se le dan hasta 10 s; el paso sigue apenas no queda nada. La foto de cada
Postgres la toma un proceso aparte que la compuerta corta a los 15 s; git, ps y docker tienen el
mismo tope. **No poder mirar es rojo y no se declara**, y lo que falló no se vuelve a esperar. La
compuerta no mata ni borra nada de lo que encuentra. Una declaración `residuo` sin nada que le
corresponda queda «sin uso», como las demás: no se declara de antemano.

Decisiones que el plan no fijaba: la ventana (la corrida de los archivos del PR, para no cargarle a
un PR lo que deje una prueba que no toca), la clave por clase (los nombres de lo que queda cambian
en cada corrida), y que un residuo se nombra por lo que es y no por un archivo y una línea (de una
base o un archivo suelto no se sabe qué línea lo dejó; un proceso sí dice qué comando lo dejó).

### Qué supone, y qué pasa si falla

- Que el Postgres de la corrida no lo usa nadie más mientras corre. Si otro lo usa, hay rojo de
  más; no se borra nada.
- Que el número de un grupo cuyo líder acaba de terminar no pasa a otro antes de la lista de `ps`,
  que se pide enseguida. Si pasara, hay rojo de más; no se mata nada.
- Que 10 s alcanzan para que se cierre lo que se está cerrando. Si no, hay rojo de más, declarable.

### Qué no mira

- Un proceso que se separa a su propio grupo (`detached`). En macOS `ps -E` no muestra el entorno de
  los programas del sistema (`sleep`, `sh`), así que una marca en el entorno no sirve para hallarlo.
- Una base o un rol de nombre fijo que P ya dejó: en la última foto no es nuevo.
- Un contenedor que no monta nada de la corrida, y lo que se escriba fuera del árbol (`/tmp`) o en
  un archivo que git ignora.
- Los recorridos: la compuerta no los corre.
- Lo que deja la suite fuera de la ventana: si el PR no trae archivos de prueba que la compuerta
  corra, la ventana queda vacía y solo se miran los archivos del árbol. Un proceso, una base o un
  contenedor que deje el código del PR, o un ayudante de prueba, al correr las pruebas de main en P
  no se ve (lo halló la revisión; ver "Cambios de la revisión").
- Redis y el bucket de S3 de la corrida: ni sus claves ni sus objetos.

### Para las tareas que siguen

- Una prueba que necesita un puerto pide el 0 y lee cuál le tocó.
- Un `TMPDIR` propio por corrida daría atribución exacta de los temporales; falta medir si las
  pruebas lo aguantan (rutas de socket más largas, cachés de las herramientas).
- `COMPUERTA_RESIDUOS_BASE`, `COMPUERTA_RESIDUOS_PLAZO_MS`, `COMPUERTA_RESIDUOS_GRACIA_MS`,
  `COMPUERTA_DOCKER` y `COMPUERTA_PS` son para las pruebas de la compuerta.

## Cambios de la revisión

Revisión (25-nov-2026). Un grave, de mantenimiento, arreglado en lo que se podía sin
cambiar el diseño:

- **«Sin residuos» decía que miró sin haber mirado.** Con un PR sin archivos de prueba que la
  compuerta corra, no corre ningún comando entre las dos fotos, y el resumen igual decía «se miraron
  procesos, contenedores, archivos, bases, roles, sesiones; quedaron 0». Un PR que solo cambia
  código, y cuyo código deja un proceso vivo cada vez que las pruebas de main lo usan, daba verde
  con esa frase (reproducido: tres procesos vivos al terminar). Ahora el vigía cuenta los comandos
  que terminaron mientras miraba; con cero, el paso mira solo los archivos del árbol y el resumen
  dice que no corrió ninguna prueba del PR. Sigue en verde: ese caso no es de esta ventana.
  Prueba: «un PR sin archivos de prueba no dice que miró los procesos que deja la suite».
- **Las cifras callaban un archivo de prueba que la compuerta no corre.** Un archivo de prueba
  fuera de un paquete con vitest y que no es node:test de `scripts/` ni de `deploy/` (por ejemplo
  `deploy/server/…`) no corre en ningún paso, y el resumen decía «el PR no agrega ni cambia
  archivos de prueba». Ahora los nombra. Prueba: «un archivo de prueba que la compuerta no corre se
  nombra…».

**Queda abierto, de diseño:** la ventana de «Sin residuos» es solo la corrida con carga de los
archivos del PR. Las fugas que más pasan vienen del código o de un ayudante, y las corren las
pruebas de main en P. Propuesta: una segunda ventana alrededor de P (nunca de C, donde las pruebas
del PR corren contra el código de main y pueden dejar cosas con razón), después de medir una vez
qué procesos deja P sobre main; lo que deje hoy se arregla o queda en la lista de K3.

**Nota (2026-11-26).** El [ADR 0179](0179-el-arbol-de-main-solo-recibe-pruebas-que-main-puede-correr.md)
cambia dos cosas de C. Una prueba de un paquete que main tiene que nombra lo del lado de las pruebas
de un paquete que main no tiene ya no cuenta como «falla con main»: no se corre en C y se declara
por archivo (`igual-con-main-archivo`). Y un archivo de node:test que no carga con main cuenta sus
pruebas (las que corrieron en P), no una sola.
