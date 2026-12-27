# 0023. Suite de conformidad del conector

Fecha: 2026-11-18. Estado: construida y revisada en una sesión nueva el mismo día; lo que
cambió la revisión está en "Cambios de la revisión". Tarea 2 de F1. Lo marcado como propuesta
no estaba pedido.

Lo pedido: una suite que cualquier conector, propio o de un tercero, tiene que pasar, y que se
corre con un comando. Queda terminada cuando el conector de mentira la pasa y una versión rota
a propósito falla en el punto esperado. Además, por el ADR 0022: la lista de entradas
maliciosas ataca también los nombres citados con `quoteIdentifier`, y la suite comprueba que el
mensaje fijo de un error no repite lo que se le mandó a la fuente.

## Decisión

**La suite trae sus propios datos; el conector trae cómo cargarlos.** Quien prueba un conector
entrega un arnés (`ConformanceHarness`): el conector y una función `start` que levanta su
fuente de prueba y le carga los datos de la suite, con los medios de esa fuente (para una base,
`create table` e `insert`; para la de mentira, tablas en memoria). Después la suite hace todo a
través del conector, como lo haría el motor. Así todos los conectores se miden contra lo mismo,
y la suite no sabe de qué fuente se trata.

**Los datos de la suite** (`fixture.ts`), inventados:

| Tabla            | Para qué                                                                                                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `types`          | Una columna por cada tipo común, con nulos, decimales de 29 cifras, enteros sobre 2^53, fechas con zona, hora de reloj sin zona y texto fuera de ASCII.             |
| `long`           | 250 filas numeradas, para los lotes y el límite de filas.                                                                                                           |
| `hostile`        | 34 valores armados para romper una consulta: comillas, barras invertidas, comentarios, marcas de parámetro, comillas parecidas de otros alfabetos, saltos de línea. |
| `hostile_column` | Una columna cuyo nombre trae las tres comillas de cierre, barras invertidas y una barra seguida de comilla.                                                         |
| `hostile_table`  | Una tabla con un nombre así.                                                                                                                                        |

**Las consultas que arma la suite** son siempre `SELECT * FROM <tabla> [WHERE <columna> =
<valor>]`, citadas con `qualifiedName` y `quoteIdentifier`, con la marca de parámetro del
dialecto o, si el dialecto no tiene parámetros, con `literal` del conector. Más una consulta mal
escrita y, si el conector declara sesión de solo lectura, un `DELETE`. Las familias `tabular` y
`api` reciben la lectura que su arnés dice que corresponde a cada tabla.

**22 comprobaciones, en orden.** Cada una corre por su cuenta, con un tiempo máximo, y cierra
lo que abrió; que una falle no detiene a las demás.

| Comprobación         | Qué exige                                                                                                                        |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `manifest`           | El conector pasa `checkConnector` y los datos de prueba calzan con sus campos.                                                   |
| `settings_versions`  | Un ejemplo guardado por cada `settingsVersion` anterior, que se lee a través de las conversiones.                                |
| `connection_test`    | La prueba de conexión pasa con pasos en orden, y no dice `not_detected` a una credencial que escribe.                            |
| `wrong_credential`   | Una credencial mala falla en `authenticate`, como `authentication`, en `test` y en `open`.                                       |
| `unreachable`        | Un servidor sin nadie falla en `resolve` o `connect`, como `unavailable`, `timeout` o `configuration`.                           |
| `no_read_permission` | Una cuenta que no puede leer falla en `read`, como `permission`.                                                                 |
| `session_methods`    | La sesión trae justo los métodos declarados (`missingSessionMethods` y ninguno de más) y se cierra dos veces.                    |
| `catalog`            | El catálogo lista las tablas con sus columnas y tipos, y avisa cuando se corta.                                                  |
| `types`              | Cada valor llega con su tipo y en su forma única (`isCommonValue`), igual al cargado.                                            |
| `batches`            | Ningún lote vacío ni más grande que lo pedido, `null` al final y de nuevo después, cerrar dos veces.                             |
| `row_limit`          | Nunca entrega menos filas que el límite, y cerrar antes de tiempo deja la sesión libre.                                          |
| `parameters`         | Un parámetro de cada uno de los ocho tipos llega con su valor exacto; nada es igual a nulo.                                      |
| `malicious_values`   | Cada valor malicioso trae su fila y ninguna otra, y nada cambia; `literal` no escribe tal cual un valor sin la forma de su tipo. |
| `identifier_names`   | Los nombres raros se leen y se filtran bien: el `identifierEscape` declarado es el de la fuente.                                 |
| `error_classes`      | Una consulta mal escrita, y una tabla o una columna que no existe, son `syntax` (`configuration` en lectura).                    |
| `error_messages`     | El mensaje fijo y el error público no repiten la marca que se mandó a la fuente, tampoco al estimar ni en un trabajo.            |
| `abort`              | Un llamado cancelado, o que ya parte cancelado, termina a tiempo y la sesión sigue usable; con `cancel`, la fuente se detiene.   |
| `estimate`           | Con `estimate`, dice bytes o filas, y una consulta mal escrita es `syntax`.                                                      |
| `async_jobs`         | Con `async_jobs`, un trabajo lanzado en una sesión se revisa, se recoge y se detiene desde otra.                                 |
| `read_only_session`  | Con `read_only_session`, un `DELETE` con una cuenta que puede escribir falla como `permission`.                                  |
| `secrets`            | Ningún secreto de prueba aparece en un diagnóstico, error, línea del registro ni nada devuelto.                                  |
| `requirements`       | Si el conector pidió la red, declara `outbound_network`.                                                                         |

**El comando.** `pnpm conformance <archivo>[#exportación] [--only id,id]`, desde la raíz o
desde el paquete. El archivo exporta el arnés o una función que lo arma. Imprime una línea por
comprobación (`PASS`, `FAIL` o `SKIP`, con el motivo) y sale con 0 si pasa todo, 1 si algo
falla y 2 si el comando está mal escrito. Termina apenas escribe el informe, aunque el conector
haya dejado algo vivo. Desde una prueba se usa `runConformance(arnés)`, que devuelve el informe. La integración continua corre el comando sobre los tres conectores de
mentira.

**Un tercer conector de mentira, `memory-inline`.** Su fuente no tiene parámetros y lee la
barra invertida como escape dentro de un valor y dentro de un nombre. Es el banco de prueba de
`literal` y de `identifierEscape: "backslash"`, que `memory-sql` no ejercita.

## Propuestas (no estaban pedidas)

- **El arnés y sus piezas.** La forma exacta de lo que entrega quien prueba un conector:
  cuentas de cada clase (buena, credencial mala, servidor sin nadie, sin permiso, que puede
  escribir), la ruta de cada tabla, una consulta lenta para cancelar, y `activeWork` para saber
  si la fuente sigue trabajando después de cancelar.
- **Lo que una fuente no puede guardar se declara.** `unsupportedTypes` saca esas columnas de
  los datos; `hostileNamesUnsupported` explica por qué no se crearon los nombres raros y la
  comprobación queda saltada con ese motivo a la vista. Sin explicación, falla.
- **Cancelar se prueba aunque el conector no declare `cancel`.** El contrato pide a todo
  conector que un llamado cancelado termine pronto; `cancel` agrega que la fuente deje de
  trabajar, y eso se comprueba solo si el arnés da `activeWork`. Un conector que declara
  `cancel` sin consulta lenta en su arnés no pasa.
- **Los secretos se buscan antes de cualquier limpieza**, en lo que el conector entrega y
  escribe, y también escritos como en una dirección (`encodeURIComponent`). El registro de la
  app oculta campos con nombre de secreto, pero el contrato dice que el conector no los escribe.
  Un secreto de prueba de menos de 8 caracteres se rechaza: no se puede buscar sin falsos
  avisos. El informe reemplaza los secretos por `[secret]`, porque se imprime en la integración.
- **Los conectores de mentira declaran `outbound_network`.** Llegan a su fuente por la puerta
  a la red del contexto, aunque la red sea de mentira; sin declararlo, `requirements` falla.
- **Tiempos por defecto**: 60 segundos por comprobación y 5 para que un llamado cancelado
  termine. El arnés los puede cambiar.
- **Textos del informe en inglés**, como los mensajes de error del producto: los lee quien
  escribe un conector.
- **El decimal se compara por su valor** (`1.50` es `1.5`), porque conserva los decimales de su
  columna en la fuente. Todo lo demás se compara tal cual.

## Lo que cuesta

- Las consultas de la suite son las más simples posibles. Un conector que entiende solo esas
  pasa, aunque falle con consultas más largas: eso lo prueban las pruebas propias del conector.
- La suite no ve si un conector entrega por partes de verdad (`streaming`): solo que respeta el
  protocolo de lotes.
- Pasar la suite no prueba que el resultado se corta e informa al llegar al límite: eso lo hace
  el motor (tarea 9), que cuenta. La suite exige del conector lo que le toca: nunca entregar
  menos que el límite y terminar a tiempo cuando se cancela.
- "El formulario se genera sin errores", que pedía el plan, se comprueba hoy solo como que los
  campos y los datos de prueba son válidos: el formulario llega con la tarea 6, que debe sumar
  esa comprobación.

## Para las tareas que siguen

- **Tareas 5, 15, 17 y 18.** Cada referencia trae su arnés, como `testing/memory-harness.ts`, y
  una prueba que corre `runConformance` y exige que no falle nada. La 5 levanta su base en un
  contenedor y crea las tablas con nombres raros; la 15 declara lo que su fuente no admite.
- **Tarea 6.** Suma a `manifest` que el formulario se dibuje desde los campos.
- **Tarea 9.** El motor cuenta los límites; la suite solo garantiza que el conector no corta
  antes.
- **Tarea 20.** La guía para escribir un conector parte del arnés de los conectores de mentira.

## Cómo se prueba

- Los tres conectores de mentira pasan: `memory-sql` las 22 comprobaciones; `memory-rows` 16,
  y salta las que son solo de `sql`; `memory-inline` 19.
- 31 versiones rotas a propósito, al menos una por cada comprobación que se puede romper. Cada
  una falla en su comprobación y solo en esa. Entre ellas: un `literal` que solo repite la comilla en una
  fuente que lee barras invertidas (`malicious_values`), un `identifierEscape` que no es el de
  la fuente (`identifier_names`), un mensaje fijo que repite la consulta (`error_messages`), un
  conector que escribe la contraseña en el registro (`secrets`) y uno que no corta al cancelar
  (`abort`).
- Un conector que no pasa la revisión falla en `manifest` y no corre lo demás; una fuente que
  no arranca se informa; una comprobación que se cuelga falla por tiempo sin detener las demás.
- El comando: qué carga, qué imprime y con qué sale en cada caso, y que termina con un conector
  que deja un temporizador vivo.

## Cambios de la revisión (2026-11-18)

Otra sesión revisó la suite desde cero. Los tres conectores de mentira pasaban y las 22
versiones rotas fallaban donde debían. Lo que sigue se encontró armando conectores rotos que la
suite dejaba pasar, o usando el comando. Tres puntos (el secreto codificado en el informe, el
secreto dentro de una fila y las opciones de recurso) los marcó también el revisor automático
del repositorio. Todo quedó con su prueba. Lo marcado como propuesta es de la revisión y no
estaba pedido.

- **El mensaje fijo se miraba en tres fallas, todas de `execute`.** Pasaba un conector que
  repetía la consulta en mayúsculas, uno que nombraba la columna que no existe y uno que
  repetía la consulta solo al estimar o al lanzar un trabajo. Ahora la marca se busca sin mirar
  mayúsculas, se provoca también una columna que no existe, y `error_messages` pasa por
  `estimate` y por `start` y `check` cuando el conector los declara.
- **Cancelar.** Un conector que seguía entregando filas después de cancelar fallaba recién
  cuando la consulta lenta terminaba sola. Ahora tiene `abortWithinMs` desde la señal, esté en
  el llamado que esté. Y se prueba un segundo caso (propuesta): el llamado que parte con la
  señal ya cancelada, que es como llega cuando su tiempo se cumplió justo antes. Un conector que
  solo escucha el aviso y no mira si la señal ya venía cancelada se quedaba colgado ahí. El
  título decía "también por tiempo" sin probarlo aparte: el tiempo cumplido llega al conector
  como una cancelación más, y eso es lo que se prueba.
- **El comando se quedaba colgado** si el conector dejaba algo vivo (una conexión sin cerrar, un
  temporizador), que es justo lo que hace un conector con fallas. Ahora sale apenas escribe el
  informe.
- **Una fuente de prueba que fallaba al apagarse hacía perder el informe entero.** Ahora el
  informe se entrega igual, y apagar tiene el mismo tiempo máximo que una comprobación.
- **El informe podía imprimir parte de un secreto**: los textos largos se cortan antes de
  quitar los secretos, y uno cortado por la mitad no se reconocía. Tampoco se quitaba el secreto
  escrito como en una dirección. Los dos casos quedan cubiertos.
- **`literal` solo se atacaba con valores de tipo texto** (propuesta). Los otros siete tipos
  llegan a `literal` y casi todos se escriben sin comillas. Ahora, con un valor que no tiene la
  forma de su tipo (un entero que no son dígitos, armado para cerrar una comilla), `literal`
  tiene que rechazarlo o encerrarlo: no puede escribirlo tal como llegó. Es la segunda barrera;
  la primera es del motor (ver tarea 9 más abajo).
- **Un secreto dentro de una fila no se veía**: las filas que entrega un resultado no quedaban
  anotadas, y `secrets` promete mirar todo lo devuelto. Ahora se anotan las columnas y cada lote.
- **`settings_versions` no exigía las opciones de recurso** en el ejemplo guardado de un conector
  `tabular` o `api`. Si algún paso desde esa versión las convierte, el ejemplo tiene que
  traerlas: sin eso, esa conversión pasaba sin probarse.
- Faltaban versiones rotas: el escape de nombres equivocado en el otro sentido (declara
  barra invertida y la fuente repite la comilla), y la contraseña escrita como en una dirección,
  que la comprobación `secrets` ya buscaba sin que ninguna prueba lo ejercitara.
- `session_methods` usa `missingSessionMethods`, como pedía el ADR 0022, y el comprobante de un
  trabajo se revisa como dato JSON en vez de forzar su tipo.

Revisado y sin cambios: las dos cosas que el ADR 0022 pedía a esta tarea se cumplen. Los dos
nombres raros delatan un `identifierEscape` equivocado en los seis cruces de comilla y escape
(repetir la comilla o barra invertida, con comilla doble, invertida o corchete), también en una
fuente que acepta las dos formas de escape. El arnés, lo que una fuente declara que no admite,
los tiempos por defecto y el informe en inglés se sostienen.

Anotado, sin cambio:

- **Tarea 9 (motor).** Antes de llamar a `literal`, y antes de mandar cualquier parámetro, el
  motor comprueba cada valor con `isCommonValue` contra su tipo. La suite solo mira que
  `literal` no empeore las cosas si eso fallara.
- El mensaje fijo no se compara con los datos de la conexión (servidor, usuario). No hay forma
  de hacerlo sin falsos avisos: un usuario de prueba suele llamarse como una palabra cualquiera.
  Las contraseñas sí se buscan, en `secrets`.
- Un conector que declara `cancel` y cuyo arnés no entrega `activeWork` pasa sin que nadie haya
  visto a la fuente dejar de trabajar. Las referencias (5, 15, 17, 18) deben entregarlo si su
  fuente permite contar las consultas en curso.
- Cuando una fuente declara que no admite nombres raros, `identifier_names` se salta y el
  escape de nombres queda sin probar: con un nombre que no existe, un escape equivocado y uno
  correcto fallan igual.

## Cambio de la tarea 17

La fuente de prueba puede omitir `wrongCredential` y `unreachable` (ADR 0040): un conector de
archivos no tiene credencial ni red. Solo vale si el conector no tiene campos secretos
(`wrong_credential` se salta) o no declara `outbound_network` (`unreachable` se salta); si no,
la comprobación falla con un mensaje que lo dice. Quien las entrega, como antes, las sigue
pasando por las mismas comprobaciones.

## Cambio de la tarea 26 (ADR 0066, 2026-11-20)

La suite pasa de 22 a 26 comprobaciones. Las nuevas: `read_options` (las opciones de una lectura
se validan contra el manifiesto), `parameter_types` (dos parámetros sin columna al lado se
comparan con su tipo), `string_escape` (el escape de los textos que declara el dialecto es el de
la fuente) y `single_statement` (dos sentencias sin punto y coma fallan, si el dialecto dice que
hace falta). La fuente de prueba entrega además `missingRead(marca)`, obligatoria sin catálogo
(`error_classes` y `error_messages` ya no se saltan), y `partialWriter`, una cuenta que escribe
solo en una parte (`connection_test`). `memory-sql` pasa 25 y salta `read_options`; `memory-rows`
pasa 17. El detalle, en el [ADR 0066](0066-segunda-ronda-del-contrato-del-conector.md).

## Cambio de otro cambio (ADR 0106, 2026-11-22)

La suite pasa de 26 a 27 comprobaciones. La nueva, `limits`, va entre `row_limit` y
`read_options`. Manda cada método con límites (`execute` o `read`; `start` y `collect` si el
conector declara `async_jobs`; `introspect` si declara `catalog`) con cada límite que no es un
número finito y mayor que 0, con cada obligatorio que falta y sin límites. Exige que cada uno
falle como `invalid_limits` sin dejar la sesión ocupada. Como `read_options`, la hace cumplir el
contrato y no el conector: está para que un cambio al contrato que deje de revisar los límites haga
fallar la suite de todos. Cada conector pasa una más: `memory-sql` pasa 26 y salta
`read_options`, y `memory-rows` pasa 18. El detalle, en el
[ADR 0106](0106-el-contrato-revisa-los-limites.md).
