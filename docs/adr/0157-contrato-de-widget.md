# 0157. El contrato de widget, su registro y su suite

Fecha: 2026-11-25. Estado: aceptada, revisada (frontera F2-1). Tarea 4 de F2, contrato de una sola
vez. La primera revisión propia aprobó el resumen con cambios (el equipo, 25-nov-2026); la segunda lo
aprobó con cambios otra vez y pidió cerrar dos graves antes de entrar a main, que se cerraron el
2026-11-26 (ver «Segunda revisión»); la tercera lo aprobó con cambios, hechos en su ronda (ver
«Tercera revisión»). El resumen que vale es el del cuerpo, y «Resumen aprobado» dice lo
mismo. Lo marcado como propuesta no lo pedía el plan.

## Contexto

El porqué de F2 («La definición de widget») pide que un tipo de widget se declare como un
conector de F1: con un manifiesto, y sin que el visor ni el constructor conozcan un widget por su
nombre. El documento de página v1 (ADR 0151) deja a esta tarea lo que depende del tipo:

- el esquema de `options` de cada tipo, y que el tipo y su versión existan;
- las ranuras, con su cantidad mínima y máxima;
- qué formas adicionales (`data.extra`) acepta, con qué nombre y con qué ranuras;
- qué eventos emite, cuáles traen un punto elegido, y qué áreas tiene un contenedor;
- la conversión de opciones entre versiones del tipo.

## Qué se decidió

El código vive en `packages/widgets/src/`: `manifest.ts` (lo que se declara y su revisión),
`registry.ts`, `page.ts` (la página contra los tipos) y `suite.ts` (la suite de contrato). Los
tipos de mentira y sus copias congeladas están en `src/testing/`.

**1. Una definición tiene cuatro partes.**

| Parte      | Qué es                                                                                                                                                      |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manifest` | Datos llanos: `contract` (hoy 1), `type`, `version` (la actual), `name` y `description` en es y en, `icon`, `category` y `exports` (`csv`, `xlsx`, `image`) |
| `versions` | Una declaración por cada versión del tipo, de 1 a N sin huecos                                                                                              |
| `upgrades` | La conversión de N a N+1, una por cada N menor que la actual                                                                                                |
| `load`     | Carga el componente. Solo la llama quien dibuja: ni registrar ni validar                                                                                    |

**2. Lo que declara cada versión.**

- `size`: mínimo y recomendado `{ w, h }` en la grilla, por punto de quiebre. Lo usan el editor y
  el agente; la validación no rechaza una caja más chica (propuesta: ver «Para las tareas que
  siguen»).
- `data`: `null` si el tipo no lleva datos. Si lleva, `required`, `compare` (si admite
  comparación), `slots` y `extra`.
  - Una ranura dice su etiqueta, `min` (0 = puede faltar) y `max` (hasta 50), los papeles que
    acepta (`dimension`, `measure`) y los tipos de columna (`DATASET_COLUMN_TYPES` de core).
  - Una forma adicional dice su etiqueta, si es obligatoria, si admite `compare` y sus ranuras.
  - Los topes son los del documento: 20 ranuras, 10 formas adicionales (`PAGE_MAX_SLOTS`,
    `PAGE_MAX_EXTRA_RESULTS`, exportados de `page-document.ts`, sin copiarlos).
- `events`: nombre → `{ label, point, value }`. `point` dice si trae el punto elegido. `value` es
  la lista de tipos de variable que el evento puede escribir con su propio valor (el de un
  control); vacía, el evento no trae valor.
- `areas`: `null`, o fijas (`{ kind: "fixed", names }`, con etiqueta), o sacadas de una opción
  (`{ kind: "option", option: "tabs", key: "id" }`: una lista de objetos con ese texto
  obligatorio).
- `options`: un objeto estricto de Zod. Cada opción de primer nivel es obligatoria o tiene valor
  por defecto (`.default()`), y el valor por defecto pasa su propio esquema.
- `optionLabels`: la etiqueta es y en de cada opción, por su camino (`tabs`, `tabs.*.label`), una
  por cada una y ninguna de más.
- `valueLabels`: la etiqueta es y en de cada valor de una lista cerrada, por camino y valor, una por
  cada uno y ninguna de más (sumado después de la revisión).

**3. Lo que un tipo no puede declarar.**

- Opciones que su copia congelada no describe: transformaciones, `refine`, valores reescritos o
  convertidos, recursión, objetos que dejan pasar claves desconocidas, o valores que no son JSON.
  Tampoco un patrón o un formato de texto fuera de la lista aprobada (después de la revisión). Da
  `options_not_plain` con `params.detail`, en el camino de la opción. Desde la segunda revisión se
  decide con una lista de lo permitido, no de lo prohibido: cada tipo de nodo, cada campo de su
  definición y lo que puede valer (`WIDGET_OPTION_NODES`). Lo que no está, no pasa.
- Más ranuras, formas adicionales o campos por ranura de los que el documento admite.
- Una opción que nombra un campo o una variable con un texto suelto. Para eso están
  `optionFieldRef()` (`{ kind: "field", field }`) y `optionVariableRef()` (`{ kind: "variable",
  name }`), con la forma de las referencias del documento (propuesta). La página reconoce una
  referencia por la forma del valor, no por la marca del esquema: todo objeto de `options` que es
  exactamente `{ kind: "field", field }` o `{ kind: "variable", name }` se revisa, lo declare así el
  tipo o no. Un tipo no puede usar esas dos formas para otra cosa: lo comprueba `reserved_shape`
  (después de la revisión).
- Código, expresiones o fórmulas en las opciones. **Esto no lo comprueba nada solo:** una
  heurística no puede decidir qué es código (la revisión del 0151 ya lo rechazó). Lo cuida la
  revisión de cada widget, y `scanForCode` sigue avisando sobre los textos del documento.

**4. Nombres y versiones.** El tipo es `^[a-z][a-z0-9-]{0,39}$` (`WIDGET_TYPE_PATTERN`, el del
documento) y su versión un entero de 1 a 1000, el `typeVersion` del documento. Un documento que
nombra un tipo que no está en el registro da `unknown_widget_type` en `/widgets/i/type`; uno que
pide una versión más nueva que la del tipo da `newer_type_version` en `/widgets/i/typeVersion`,
con `typeVersion` y `currentVersion`. Nunca se acepta en silencio ni se recorta. Lo que no empieza
con `x-` es del catálogo; un tipo de afuera se llama `x-<autor>-<tipo>` (después de la revisión).

**5. La página contra los tipos: `validatePageWidgets(raw, registry)`.** Corre `validatePage` y,
solo si la página pasó entera, revisa cada widget contra la declaración **de su propia versión**,
con las rutas del documento como llegó. Mismo formato: `{ path, reason, params }`, tope de 100.

| Qué                       | Problema                                                                                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `options`                 | Las razones de estructura de Zod, en `/widgets/i/options/…` (`not_allowed`, `unknown_key`, `required`…)            |
| Referencias en `options`  | `unknown_field` (el campo no sale de la forma principal) o `unknown_variable`                                      |
| `data` sin tipo con datos | `data_not_allowed`; un tipo que pide datos y no los tiene, `required`                                              |
| Ranuras                   | `unknown_slot` (con `allowed`), `required`, `too_few`, `too_many`, `wrong_role`                                    |
| `extra`                   | `unknown_extra`, `required` si es obligatoria; sus ranuras, como las principales                                   |
| `compare`                 | `compare_not_allowed`, en la principal o en una adicional                                                          |
| Eventos                   | `unknown_event`; `event_without_point` (punto en `from` o en `pass`); `event_without_value`; `wrong_variable_type` |
| Contenedores              | `not_a_container`, `unknown_area` (con `allowed`), `duplicate_name` si repite un área                              |

- El papel de un campo sale de la forma: `groupBy` es dimensión; medidas y calculados, medida
  (`shapeFieldRoles`, exportado de core: una sola cuenta para el documento y el contrato). Una
  variable de campo se revisa por cada candidato. Sin `groupBy` ni `measures`, el documento no
  conoce los campos y no se revisa nada: va al guardado, como en el 0151.
- Los tipos de columna de una ranura no se revisan aquí: el documento no los conoce. Los revisa el
  guardado (tarea 5), con el registro.

**6. Versión del tipo y su conversión.** Toda versión publicada tiene una copia congelada
(`freezeVersion`): lo que el documento puede nombrar en ella. Son el esquema de opciones (su JSON
Schema de entrada, con los valores por defecto, y sus reglas enteras en `optionRules`: ver «Cambios
de la revisión»), las ranuras (`min`, `max`, papeles y tipos), las formas adicionales, los eventos
(`point`, `value`) y las áreas. Quedan fuera las etiquetas y el
tamaño, que se corrigen sin versión nueva. Así cambiar en el lugar un valor por defecto, el máximo
de una ranura o un evento, que cambia cómo se leen las páginas guardadas, falla en la suite
(`frozen_mismatch`).

- Para cambiar algo de una versión se suma la N+1, con su declaración, su copia congelada y la
  conversión de N a N+1.
- La conversión recibe y devuelve las partes que el tipo controla (`WidgetParts`: `options`,
  `data` e `interactions`). No toca identidad, disposición, título ni visibilidad. Es propuesta: el
  plan decía «de opciones», pero con solo opciones una ranura o un evento no se podrían renombrar
  nunca.
- Al validar, un widget de una versión anterior se valida en la suya, se convierte, y la página
  convertida se valida entera otra vez. Si la conversión lanza o deja la página inválida, da
  `type_upgrade_failed` en `/widgets/i/typeVersion`: es un error del tipo, y la página guardada no
  cambia. La respuesta dice qué widgets subieron (`upgradedWidgets`).
- Las áreas de un contenedor no se pierden al convertir: sus hijos quedarían sin lugar. La suite lo
  comprueba con los ejemplos.

**7. El registro.** `createWidgetRegistry()`: `register`, `get`, `require`, `parseOptions`, `list`.
Registrar revisa la definición entera (`reviewWidgetDefinition`) sin ejecutar la carga ni las
conversiones. Después de la revisión, `register` pide de dónde viene el tipo (`origin`) y guarda una
copia propia de la definición. Desde la segunda revisión, esa copia sale de lo revisado, no de leer
la definición otra vez, y las opciones se validan con un esquema armado desde la copia congelada
(`parseOptions`): ninguna función del autor llega a lo que valida. Un tipo inválido lanza
`validation_failed` con sus problemas; uno repetido, `conflict` con `duplicate_widget_type`. El tope
es de 500 tipos (el catálogo tiene 49): el que pasa lanza `conflict` con `registry_full` y no entra,
sin tocar los anotados. `describeWidget` da lo que declara un tipo en datos llanos, con el esquema
de opciones en JSON Schema, para la API, el panel de F3 y el agente de F5.

**8. La suite: `checkWidgetContract(definition, harness)`.** El arnés trae las copias congeladas y
ejemplos por versión (`{ parts, variables? }`). Mira, en orden: la definición; que cada copia
congelada sea igual a su versión; que cada versión tenga un ejemplo y que valide dentro de una página
de un widget, en su versión y sin convertir (después de la revisión); que la conversión de cada
ejemplo dé exactamente su par de la versión siguiente y no quite áreas; y que el componente cargue
en su plazo (5 s por defecto, lo corta la suite). Los problemas tienen ruta dentro de la definición o del arnés (`/versions/1/options`,
`/examples/2/basic/parts`); los de un ejemplo llevan la razón de la página. Un tipo real la corre
en su prueba con sus `schemas/<tipo>.v<N>.json`.

**9. El costo, para todo tipo.** El esquema de opciones lo escribe el autor del tipo, y puede no
tener topes. El contrato no confía en él (el tiempo de una expresión regular se cerró después de la
revisión, con la lista de patrones aprobados):

- el documento ya acota `options` (1 MiB, 16 niveles, listas de 500);
- `safeParse` del esquema del tipo va en un `try`: si Zod no puede juntar los problemas
  (`RangeError`, ADR 0151 «Segunda revisión»), el widget da `too_many_problems` en
  `/widgets/i/options` y la validación no cae;
- de los problemas de Zod de un widget se traducen a lo más 101; si había más, se dice con
  `too_many_problems`.

La prueba «un esquema de opciones sin topes no hace caer la validación» arma 500 × 500 números
bajo un solo elemento de una lista, y bajo un solo valor de un mapa, en una opción sin tope: 250.000
problemas que Zod junta con `push(...lista)`. Sin el `try`, las dos caen con `RangeError`; con él,
dan `too_many_problems` en `/widgets/0/options`. Con 500 × 500 bajo una clave de objeto, Zod no cae
(los junta por su camino compilado), y esa forma no sirve para la prueba.

Costo del caso de la lista (504 KB), cinco corridas dentro del turno: 147 a 172 ms. Se repite desde
la raíz con:

```sh
pnpm --filter @mixto/widgets exec tsx -e '
Promise.all([import("./src/index.ts"), import("./src/testing/index.ts"), import("zod")]).then(([w, m, { z }]) => {
  const options = z.strictObject({ m: z.array(z.array(z.array(z.string()))).nullable().default(null) });
  const reg = w.createWidgetRegistry();
  for (const d of m.MOCK_WIDGETS) reg.register(d.manifest.type === "kpi-card" ? { ...d, versions: { 1: { ...d.versions[1], ...m.labelled(options) } } } : d, "catalog");
  const raw = JSON.parse(require("node:fs").readFileSync("../core/fixtures/page/v1-five-widgets.json", "utf8"));
  raw.widgets[0].options = { m: [Array.from({ length: 500 }, () => Array(500).fill(1))] };
  for (let n = 0; n < 5; n += 1) { const t = performance.now(); const r = w.validatePageWidgets(raw, reg); console.log(JSON.stringify(raw).length, "bytes,", Math.round(performance.now() - t), "ms,", r.ok ? "ok" : r.problems.map((p) => p.reason).join()); }
});'
```

## Lo que se supone, y qué pasa si falla

- **Que la conversión de un tipo es correcta.** La suite la prueba con sus ejemplos. Si falla con
  una página real, esa página da `type_upgrade_failed`: no se abre convertida y no se guarda encima.
  Nada se pierde: la guardada sigue en su versión.
- **Que un esquema llano solo lanza `RangeError`.** Al validar una página no corre código del autor
  del tipo, salvo sus conversiones, que corren con un widget en versión vieja. Lo asegura cómo se
  arma lo que valida, no una lista de lo prohibido: el registro valida con un esquema armado desde
  las reglas congeladas, que son datos, con los constructores de Zod de la lista cerrada; ninguna
  función del autor se copia (segunda revisión). Lo que sí corre del autor, y solo al revisar y
  registrar la definición: un valor por defecto escrito como función (`.default(() => …)`) y una
  opción escrita como getter, que se leen una vez. Si lanzan ahí, la definición no pasa
  (`cannot_freeze`). Lo que corre al validar es Zod; si lanza algo que no es `RangeError`, se lanza:
  es un error de la app o de la librería.
- **Que el visor y el agente leen las opciones resueltas** (`resolveWidgetOptions`), con los valores
  por defecto del tipo, y no el `options` guardado.

## Propuestas: lo que el plan no pedía

- La conversión sobre `options`, `data` e `interactions`, no solo opciones.
- `optionFieldRef` y `optionVariableRef`, y que la página revise esas referencias.
- Los papeles de una ranura (`roles`).
- `value` en los eventos (qué tipos de variable escribe un control) y `event_without_value`.
- Las áreas sacadas de una opción.
- `optionLabels` por camino, fuera de la copia congelada: corregir una etiqueta no pide versión.
- Congelar toda la declaración de una versión, no solo sus opciones.
- El tope del registro.

## Para las tareas que siguen

- **No es de esta tarea:** los widgets reales del catálogo (tareas 12 a 18), el visor (9) y el
  constructor (F3). Cada widget real es un paquete que declara su definición, sus copias congeladas y
  sus ejemplos, y corre `checkWidgetContract` en su prueba. Cada uno suma `zod` a su
  `package.json`, y eso cambia `pnpm-lock.yaml`: no pueden entrar dos a la vez.
- **Tarea 5 (guardar).** Corre `validatePageWidgets`, no solo `validatePage`. Revisa además los tipos
  de columna de cada ranura (`slot.types`) contra las columnas del dataset. Decide si un tipo no
  instalado deja guardar como borrador; nunca se descarta el widget. Decide también si guarda la
  página convertida o la deja en su versión hasta el próximo guardado.
- **Tarea 9 (visor).** Arma el registro al cargar sin nombrar tipos: la lista de paquetes de widget
  sale de la instalación, como los conectores (ADR 0081). Registra cada uno con su `origin`: los
  paquetes del catálogo como `"catalog"` y los demás como `"external"`; es lo único que impide que un
  tercero use un nombre del catálogo. Pide el componente con `load` solo para
  los tipos de la página, y le pasa `resolveWidgetOptions`. Un `load` que falla aísla ese widget.
- **Tarea 17.** Un control lee el valor que muestra de la variable de su `set_variable` en `change`.
- **Tarea 22 y F3.** Traducen las razones de `WIDGET_DEFINITION_REASONS`, `WIDGET_SUITE_REASONS` y
  `WIDGET_PAGE_PROBLEM_REASONS` con claves es y en; una prueba debe compararlas.
- **Lo que el catálogo puede necesitar y este contrato no deja declarar sin versión 2.** Se suma
  como declaración opcional en una versión 2 del contrato (`contract: 2`), sin invalidar páginas:
  - una referencia en `options` a un campo de una forma adicional (hoy solo la principal);
  - profundizar (tercera tanda): un evento o capacidad de nivel, con el documento v2;
  - que el tamaño mínimo rechace una caja más chica: hoy no, porque obligaría a que el mínimo no
    suba entre versiones (una conversión no toca la disposición);
  - capacidades que hoy no se ven: descripción accesible (tarea 22), pantalla completa (34).
- **Mejora posible.** Revisar los widgets también cuando la página trae problemas en otras partes,
  para dar todo en una vuelta (la misma mejora que el 0151 deja para sus reglas cruzadas).
- **Lo que sigue sin comprobarse solo:** que una opción no sea código ni fórmula, y que los colores
  de las opciones salgan del tema (una opción de color tiene que ser un nombre del tema, no un valor).
  Son de la revisión de cada widget.
- **Observaciones de la revisión que quedan para después** (no cambian el formato de la copia
  congelada ni lo que declara un tipo):
  - **Las conversiones no se congelan.** Cambiar una conversión publicada junto con sus ejemplos
    pasa la suite. Una conversión es código; congelarla pediría congelar ejemplos de páginas reales
    por versión. Lo cuida la revisión de cada widget.
  - **`resolveWidgetOptions` se traga cualquier error** y devuelve `null`; `optionProblems` solo se
    traga `RangeError`. El registro valida con un esquema armado desde la copia congelada, que no
    tiene ninguna función del autor, así que otro error es de la app o de Zod. La tarea 9 decide si el visor lo muestra como error o lo aísla.
  - **El plazo de carga de la suite (5 s)** puede dar rojo falso con un componente pesado y la
    máquina cargada. Se sube con `loadTimeoutMs`; la tarea 9 dice cuánto pesa un componente real.
  - **Las formas adicionales tienen nombre fijo:** un gráfico con una forma por capa las declara una
    por una, hasta diez. Si el catálogo pide más, va como declaración optativa en `contract: 2`.
  - **Qué recibe el componente** lo fija la tarea 9; `WidgetDefinition<Component>` lo deja sumar.
- **Una dirección no tiene forma aprobada** (ver «Cambios después de la revisión», grave 2). El
  catálogo la pide para la imagen, el botón o enlace y la galería de fichas. La tarea de la imagen,
  que es la primera que la usa, suma a la lista una dirección web que no reescriba el valor, con su
  caso, su medida con textos de 20.000 caracteres y su razón en este ADR. Sumarla no rompe ninguna
  copia congelada.

## Cambios de la revisión

Revisó Fable 5.2 con esfuerzo alto, el 2026-11-25. Dos graves, los dos de mantenimiento: uno
arreglado en la ronda y uno abierto, que pide otra ronda. Ninguno de la fase.

### Grave arreglado: la copia congelada no decía todo lo que Zod valida

Era solo el JSON Schema del esquema de opciones, y lo que no se podía congelar se buscaba con una
lista de lo prohibido. Tres clases de cambio a una versión publicada pasaban la suite en verde:

- lo que el JSON Schema no dice: el protocolo y el dominio de `z.url()`, el algoritmo de `z.jwt()`,
  las banderas del patrón de un formato (`z.email({ pattern: /…/i })`);
- lo que `.meta()` pisa: `z.string().max(5).meta({ maxLength: 100 })` congelaba 100, y bajar el
  máximo real a 3 no cambiaba la copia. Ese mismo JSON Schema es el que leen la API, el panel y el
  agente;
- un formato propio (`z.stringFormat("x", fn)`), que valida con una función del autor y pasaba por
  llano.

El arreglo no suma casos a la lista de lo prohibido: congela las reglas enteras.

- `freezeVersion` suma `optionRules`: la definición de Zod de cada nodo del esquema, en datos llanos
  (`freezeOptionRules`). Es lo que Zod lee al validar, así que nada de lo que se valida queda fuera.
  Un patrón se guarda con sus banderas. El texto de un error (`error`) no entra: no cambia qué se
  acepta.
- Lo que no es un dato no se puede congelar, y la definición no pasa: una función o recursión dan
  `options_not_plain` con `detail: "cannot_freeze"`.
- Zod pone dos funciones propias en definiciones llanas, y esas se dejan: el `when` de sus
  revisiones de largo, y el `fn` de un formato que es solo un patrón (`z.hex()`, `z.hash()`,
  `z.stringFormat("x", /…/)`), cuyo patrón queda congelado en `pattern`. Las dos se comparan con las
  de la librería que está corriendo, no con una copia. Una función del autor no es ninguna de esas.
- `.meta()` solo puede llevar `title`, `description` y `widgetReference`. Otra clave da
  `options_not_plain` con `detail: "meta"`.
- Las diez copias de los tipos de mentira se escribieron de nuevo (no estaban en main). Pesan 38,7 KB
  entre todas.

**Lo que se supone.**

- Que la forma interna de la definición de Zod no cambia sin que cambie la versión de `zod`, que
  está fija (4.6.7). Si al subirla cambia, las copias dan `frozen_mismatch` o un esquema llano da
  `cannot_freeze`: falla en rojo, nunca en silencio, y nada se pierde. Subir `zod` pasa a ser una
  tarea que vuelve a escribir las copias, con revisión. La prueba «un esquema llano con todo lo que
  Zod ofrece para JSON se puede congelar» avisa primero.
- Que el autor no engaña a propósito: quien escribe una función con el mismo texto que la de Zod y
  le suma un `pattern` pasa. El contrato cuida de errores, no de un paquete instalado con mala fe,
  que igual corre su código en `load` y en las conversiones.

**Rojo sin el arreglo.** Con `manifest.ts` como estaba (`c19d575`), fallan seis casos de
`suite.test.ts`: los cuatro `frozen_mismatch` (protocolo, dominio, algoritmo y banderas) y los dos
`options_not_plain` (`meta` y el formato propio).

### Grave que quedó abierto: una expresión regular del autor podía colgar la validación

**Nota del 27-dic-2026:** ya está cerrado. Ver «Grave 2, cerrado: solo patrones y formatos aprobados»,
más abajo. Lo que sigue describe cómo era entonces.

El punto 9 decía que el tope de costo vale para todo tipo. Vale para la caída (`RangeError`) y para
la cantidad de problemas. No vale para el tiempo: con `t: z.string().regex(/^(a+)+$/)` en un tipo y
un texto de 28 caracteres en la página, `validatePageWidgets` tarda 2,1 s, y se dobla con cada
carácter más (24: 82 ms; 26: 399 ms). Con 40 son horas, y el documento admite textos de 20.000.
Quien pueda guardar una página deja muerto el proceso si un solo tipo registrado tiene un patrón así.

No se arregló en esta ronda porque pide una decisión que toca al catálogo:

- **El camino fácil** es buscar patrones peligrosos con una heurística. No basta: no hay heurística
  que los encuentre todos, y este ADR ya rechazó una para el código.
- **El camino correcto** es que un esquema de opciones solo use patrones aprobados: los que exporta
  `core` (`PAGE_NAME_PATTERN`, `WIDGET_TYPE_PATTERN`) y los formatos de Zod. Un `regex` con otro
  patrón da `options_not_plain`. Va en `plainOptionProblems`, con su caso en `suite.test.ts`. Es
  más largo: hay que ver qué patrones pide el catálogo de F2 antes de cerrar la lista, y decidir si
  `templateLiteral` entra.
- Las conversiones (`upgrades`) son código del autor y pueden tardar lo que quieran: eso no lo
  cierra ningún esquema, y sigue siendo de la revisión de cada widget.

### Lo medido

Fuera del turno (lo tenía otro hilo), con el arreglo, tres corridas: 500 tipos se registran en 27 a
49 ms; una página de 200 widgets de 55 tipos distintos, con 50 columnas cada uno y errores en las
opciones (715 KB), se revisa en 57 a 78 ms.

Diez reglas se pueden quitar sin que una prueba dé rojo: el `too_few` de una ranura, la forma
adicional obligatoria, las ranuras de una forma adicional, la referencia a un campo en un widget sin
datos, cuatro detalles de `options_not_plain` (`coerce`, `rewrite`, `regex_flags`, `recursive`), el
tope de eventos, una conversión que no es función y la versión sobre el tope. Hoy funcionan: quedan
como observación.

### Menores, sin arreglar

Van al informe de la revisión, cada uno con su falla.

1. `option_without_default` se salta con `.optional().nullable()`, con una unión que tiene una rama
   optativa y con `.optional().readonly()`.
2. `bad_default` solo mira el primer nivel: un valor por defecto anidado que no pasa su esquema
   llega al componente.
3. Con dos widgets en versión vieja y una sola conversión rota, `type_upgrade_failed` culpa a los
   dos tipos.
4. La suite da dos problemas por una conversión rota, y uno con la ruta
   `/examples/N/nombre/typeVersion`, que no existe en el arnés.
5. Nada impide que un tipo use `{ kind, field }` o `{ kind, name }` para otra cosa: la página le da
   `unknown_field` a una opción válida.
6. Las áreas sacadas de una opción no exigen el patrón de nombres: una pestaña con un `id` con
   espacios pasa la definición y nunca puede tener hijos.
7. `testing/index.ts` dice que las copias se escriben con `UPDATE_SCHEMAS=1`, y nada lee esa
   variable.
8. Un valor por defecto escrito como función (`.default(() => …)`) pasa por llano: corre cuatro
   veces al revisar la definición y en cada validación; si lanza, `validatePageWidgets` lanza ese
   error. La copia congela el valor que dio, no la función.

## Resumen aprobado

Aprobado **con cambios** por la revisión propia (Fable 5.2 con esfuerzo alto, 2026-11-25; decisión
del equipo del 25-nov-2026). Los cambios son las frases en negrita. La segunda revisión (2026-11-26)
encontró que este texto contradecía el código en varios puntos (su menor 6): se corrigió el
2026-11-26 para que diga lo que el código hace hoy, y lo corregido va en cursiva. El texto aprobado
tal como estaba sigue en el historial (`8e43bde`). Este resumen y el del cuerpo dicen lo
mismo; si alguna vez difieren, vale el de otro cambio.

**Qué declara un tipo.**

- `manifest`, en datos llanos: `contract: 1`, `type`, `version` (la actual), nombre y descripción en
  es y en, icono, categoría y qué exporta.
- `versions`, de 1 a N sin huecos. Cada versión declara:
  - `size`: mínimo y recomendado por punto de quiebre. No rechaza;
  - `data` (`null` si no lleva): ranuras con `min`, `max`, papeles (dimensión o medida) y tipos de
    columna; formas adicionales (`extra`) por nombre, con sus ranuras y si admiten `compare`;
  - `events`: si traen el punto elegido (`point`) y qué tipos de variable escriben con su valor
    (`value`);
  - `areas` de un contenedor, fijas o sacadas de una opción (`tabs[].id`);
  - `options`, un objeto estricto de Zod con valores por defecto, `optionLabels` (es y en) por
    camino _y `valueLabels` (es y en) por cada valor de una lista cerrada, también por cada clave de
    un mapa de lista cerrada._
- `upgrades` de N a N+1, y `load`, la carga diferida del componente.

**Lo que no puede declarar.**

- **Un esquema de opciones que no sea solo datos:** transformaciones, `refine`, reescrituras,
  recursión, objetos no estrictos, valores que no son JSON, **una función propia (un formato hecho
  con una función) o un `.meta()` con claves que describen el valor.** _Se decide con una lista de
  lo permitido: cada tipo de nodo, cada campo de su definición y lo que puede valer
  (`WIDGET_OPTION_NODES`). Lo que no está da `options_not_plain` con su camino. Un patrón o un
  formato de texto fuera de la lista aprobada, tampoco. El valor por defecto escrito como función se
  lee una vez al registrar y queda como dato._
- Opciones de primer nivel optativas sin valor por defecto _(cualquier forma que deje faltar la
  clave)._
- Más ranuras, formas adicionales o campos de los que el documento admite.
- **Las formas `{ kind: "field", field }` y `{ kind: "variable", name }` para otra cosa que una
  referencia** _(lo comprueba `reserved_shape`)._

**Lo que el contrato no comprueba solo, y cuida la revisión de cada widget.** Son cuatro cosas:

- que una opción no sea código ni fórmula;
- **que un campo o una variable no vayan como texto suelto en vez de una referencia** (el tipo de
  mentira `chart-spec` lo hace, y pasa);
- **que un color salga del tema;**
- **que una conversión no tarde de más** _(el tiempo de una expresión regular lo cierra la lista de
  patrones aprobados)._

**Nombre y versión.** El tipo usa el patrón del documento y su versión es el `typeVersion`. Un tipo
que no está da `unknown_widget_type` en `/widgets/i/type`. Una versión más nueva que la registrada
da `newer_type_version` en `/widgets/i/typeVersion`. Nunca se acepta en silencio ni se recorta.

**La página contra los manifiestos: `validatePageWidgets(raw, registry)`.** Corre `validatePage`, y
solo si pasó entera revisa cada widget contra la declaración de su propia versión, con las rutas del
documento como llegó y el mismo formato `{ path, reason, params }`:

- `options`, con el esquema del tipo;
- ranuras (`unknown_slot`, `required`, `too_few`, `too_many`, `wrong_role`) y `extra`
  (`unknown_extra`, más sus ranuras);
- `compare_not_allowed`;
- eventos: `unknown_event`, `event_without_point`, `event_without_value` y `wrong_variable_type`;
- áreas: `not_a_container`, `unknown_area` y `duplicate_name`;
- referencias dentro de `options` (`unknown_field`, `unknown_variable`).

**El tope de costo cubre la caída y la cantidad de problemas, para todo tipo:** si el esquema del
tipo no puede juntar sus problemas (`RangeError`), el widget da `too_many_problems` y la validación
no cae; de Zod se traducen a lo más 101 problemas por widget. **No cubre el tiempo de lo que escribe
el autor.** _Al validar, lo único del autor que corre son sus conversiones: el registro valida con
un esquema armado desde la copia congelada, sin ninguna función del autor, y los patrones son los
aprobados._

**Cómo sube la versión de un tipo.** Cada versión tiene una copia congelada (`freezeVersion`), que la
suite compara. **Lleva el JSON Schema de las opciones y sus reglas enteras (`optionRules`),** más
ranuras, formas adicionales, eventos y áreas; deja fuera etiquetas y tamaño. Cambiar una versión
publicada falla (`frozen_mismatch`): se suma la N+1 con su conversión. _El registro valida con el
esquema armado desde esas reglas._

La conversión va sobre `options`, `data` e `interactions`. Cada ejemplo de la N convertido tiene que
dar exactamente su par de la N+1 y no quitarle áreas a un contenedor. Al validar, un widget viejo se
valida en su versión, se convierte, y la página convertida se valida otra vez. Si falla, da
`type_upgrade_failed` y la página guardada no cambia. **Las conversiones no se congelan.**

**Por qué se aprueba.** Lo que pide el catálogo de F2 se puede declarar sin `contract: 2`:

| Caso                                     | Cómo se declara                                                       |
| ---------------------------------------- | --------------------------------------------------------------------- |
| Tabla con columnas que define la persona | Ranuras, y una lista de opciones con `optionFieldRef()` por columna   |
| Gráfico con capas                        | Una lista de capas en `options`, con referencias a la forma principal |
| Contenedor con pestañas                  | `areas` sacadas de `options.tabs[].id`                                |
| Filtro que fija una variable             | Un evento con `value` y `set_variable` sin `from`                     |
| Texto sin datos                          | `data: null`, o `data.required: false`                                |
| Widget de un tercero                     | _La misma definición y suite; se llama `x-<autor>-<tipo>`_            |

_Las etiquetas de los valores de una lista cerrada y el espacio de nombres de los tipos, que este
resumen dejaba abiertos, se decidieron después de la revisión: `valueLabels`, obligatorias desde ya,
y `x-<autor>-<tipo>` para un tipo de afuera, que `register(definition, origin)` comprueba._

**Abierto, y por qué no frena.** Todo esto se suma después como declaración optativa, sin tocar los
tipos ya escritos ni invalidar páginas:

- una referencia a un campo de una forma adicional. Hoy una capa que dibuja desde `extra` no puede
  nombrar sus campos. Se suma como una forma nueva de tres claves, que el contrato 1 no reconoce;
- las formas adicionales tienen nombre fijo: un gráfico con una forma por capa las declara una por
  una, hasta diez;
- qué recibe el componente. `WidgetDefinition<Component>` es genérico: lo fija la tarea 9;
- la tercera tanda (profundizar) pide `contract: 2`, como ya dice «Para las tareas que siguen»;
- el guardado (tarea 5): los tipos de columna de cada ranura, y qué hacer con un tipo no instalado.

**Rutas sensibles.** De acuerdo con sumar `^packages/widgets/src/` sin `testing/`: es un contrato de
una sola vez, y `validatePageWidgets` va a decidir qué página se guarda. Las copias congeladas de
cada widget real (`schemas/`) deberían entrar también, como `^packages/core/schemas/`: una copia que
se edita junto con su versión deja pasar el cambio.

## Cambios después de la revisión

Segunda ronda, el 2026-11-25 (Opus 5.5 con esfuerzo alto), por decisión del orquestador: todo lo
que dejó la revisión se cierra antes de entrar a main, porque el contrato todavía no tiene ningún
widget real encima y cambiarlo hoy no cuesta una versión de cada tipo. «Resumen aprobado» queda
como estaba; esto es lo que cambió desde entonces, punto por punto.

### Grave 2, cerrado: solo patrones y formatos aprobados

Una expresión regular del autor podía colgar la validación (`/^(a+)+$/`: 2,1 s con 29 caracteres,
el doble con cada uno más). El camino fácil era buscar patrones peligrosos; no basta, porque
ninguna heurística los encuentra todos. Se hizo el correcto: **lista cerrada**.

- Un esquema de opciones solo puede usar los patrones de `WIDGET_OPTION_PATTERNS`, que exporta
  `core` (`packages/core/src/widget-option-patterns.ts`), y los formatos de Zod de
  `WIDGET_OPTION_FORMATS`. Cualquier otro `regex`, un `templateLiteral` o un formato de texto que no
  está en la lista da `options_not_plain` **con el camino de la opción** (`/versions/1/options/t`,
  `/versions/1/options/spec/layers/*/id`), con `detail: "pattern"` o `"format"`.
- Se compara lo que la expresión hace (su texto y sus banderas), no de dónde viene. Los patrones de
  los formatos de Zod se sacan de la librería que corre, como el `when` de la ronda anterior: un
  `z.iso.date({ pattern })` con otro patrón, o un `datetime` con otra precisión, no pasa.
- Toda expresión regular que aparezca en cualquier parte de una definición, aunque no esté en un
  formato, tiene que estar en la lista. Hoy Zod 4.6.7 no pone ninguna fuera de un formato; si una
  versión nueva lo hace, la regla la atrapa (caso «una expresión regular fuera de un formato»).
- Ahora todos los `options_not_plain` dicen el camino de su opción, no solo los de patrones. Los
  que no se pueden ubicar (`cannot_freeze`, `cannot_copy`) van en `/versions/N/options`.
- `regex_flags` ya no es un detalle aparte: un patrón aprobado con banderas no es el patrón
  aprobado, y da `pattern`. La rama se borró.

**La lista sale del catálogo de F2.** Se recorrió «Catálogo de widgets de F2» tipo por tipo:

| Lo que pide el catálogo                                                    | Cómo se declara                                       | Patrón                    |
| -------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------- |
| Identificador (pestañas, sección, panel lateral, contenedor que se pliega) | `z.string().regex(PAGE_NAME_PATTERN)`                 | `name` de core            |
| Color (formato condicional, bandas, cuadrantes, líneas de referencia)      | `z.enum(THEME_COLOR_TOKENS)` o una paleta y un índice | ninguno: lista del tema   |
| Formato de número (tarjeta, tabla, ejes, viñeta, medidor)                  | `z.enum(DATASET_COLUMN_FORMATS)` y decimales enteros  | ninguno                   |
| Fecha fija (anotaciones, líneas y bandas de referencia, proyección)        | `z.iso.date()` o `z.iso.datetime()`                   | `date`, `datetime` de Zod |
| Dirección (imagen, botón o enlace, galería de fichas)                      | La decide su tarea: ver abajo                         | ninguno por ahora         |
| Campo o variable (columnas de tabla, capas, selector de métrica)           | `optionFieldRef()`, `optionVariableRef()`             | el de la referencia       |
| Granularidad, atajos de fecha, forma de la marca, orden                    | `z.enum(...)`                                         | ninguno                   |
| Umbrales, metas, rangos, cuadrantes                                        | `z.number()` con sus topes                            | ninguno                   |
| Texto con formato y valores dinámicos, rótulos, notas                      | `z.string().max(…)`                                   | ninguno                   |

Lo que no cabe en una lista cerrada, y por qué no hace falta:

- **Un formato escrito como plantilla** (`#,##0.00`, `dd/MM/yyyy`): es un lenguaje propio, y
  validarlo con un patrón es justo lo que no se puede acotar. El formato va estructurado (estilo,
  decimales, compacto), y la moneda, el idioma y la zona horaria salen de la configuración del
  espacio, como ya pide «Formato y tema».
- **Un color escrito como valor** (`#ff0000`, `oklch(…)`): el catálogo no lo puede pedir, porque
  los colores salen del tema. `colorSchema` de core es del editor de temas, no de un widget.
- **Los valores dinámicos de un texto** (`{venta}`): los lee el componente al dibujar; el esquema
  solo acota el largo.
- **Múltiplos pequeños** repite un gráfico: si nombrara el tipo en `options`, sus opciones no se
  podrían validar. Va como contenedor con un área fija, con el gráfico como hijo, y no pide
  `WIDGET_TYPE_PATTERN`.
- **Una dirección** no está aprobada todavía, aunque el catálogo la pide. El formato `url` de Zod
  reescribe el valor: recorta los espacios y quita tabulaciones y saltos de línea, así que el
  componente no recibiría lo que guarda el documento. Es lo mismo que el contrato prohíbe con
  `rewrite`, y aprobarlo sería una excepción sin decirlo. `z.url()` además acepta cualquier
  protocolo, también `javascript:`. La decide la tarea de imagen y enlace (una dirección web que no
  reescriba nada, con su caso y su medida); sumarla entonces no rompe ninguna copia. Caso: «una
  dirección web, que recorta el valor» da `format`. Medido con Zod 4.6.7, desde `packages/widgets`:

  ```sh
  node -e 'const { z } = require("zod"); for (const [n, s] of [["httpUrl", z.httpUrl()], ["url", z.url()]]) { const v = "  https://ejemplo.test/a\tb\n "; console.log(n, JSON.stringify(v), "->", JSON.stringify(s.parse(v))); }'
  # httpUrl "  https://ejemplo.test/a\tb\n " -> "https://ejemplo.test/ab"
  # url "  https://ejemplo.test/a\tb\n " -> "https://ejemplo.test/ab"
  ```
- El correo, los identificadores de Zod (`uuid`, `nanoid`…), la hora sola y las revisiones de texto
  (`startsWith`, `lowercase`) no los pide ningún tipo: quedan fuera. `z.email()` además tiene un
  patrón ambiguo (`(?:X+\.)*X*X@`).

Empezar estricto es lo correcto: sumar un patrón aprobado después no invalida ninguna copia
guardada. Quitarlo sí, así que cada uno que se sume trae su caso, su medida y su razón aquí.

**Lo medido.** Dentro del turno, cinco corridas por fila. Cada patrón aprobado con 50 textos de
20.000 caracteres hechos para recorrer el patrón entero antes de fallar (la página queda justo
bajo 1 MiB), y una página de 200 widgets con todos los patrones a la vez:

| Qué se valida                     | Tamaño    | Tiempo     | Problemas |
| --------------------------------- | --------- | ---------- | --------- |
| name                              | 1002896 B | 7 a 15 ms  | 50        |
| date                              | 1002896 B | 5 a 6 ms   | 50        |
| datetime offset=false local=false | 1002896 B | 6 a 7 ms   | 50        |
| datetime offset=false local=true  | 1002896 B | 7 a 8 ms   | 50        |
| datetime offset=true local=false  | 1002896 B | 6 a 7 ms   | 50        |
| datetime offset=true local=true   | 1002896 B | 7 a 7 ms   | 50        |
| 200 widgets, 6 patrones cada uno  | 992572 B  | 13 a 15 ms | 101       |

Todas las páginas fallan en las opciones de sus widgets (`bad_format` en `/widgets/0/options/v/0` y
siguientes), así que la revisión llega a cada texto; ninguna se corta antes en el documento. La de
200 widgets corta en el tope de 100 problemas. Para comparar, el patrón del grave, que ya no pasa
la definición, corrido a mano con Zod: `886 ms` con 26 caracteres. La dirección ya no se mide:
no está aprobada.

Se repite desde la raíz con el comando de abajo.

```sh
pnpm --filter @mixto/widgets exec tsx -e '
Promise.all([import("./src/index.ts"), import("./src/testing/index.ts"), import("@mixto/core"), import("zod")]).then(([w, m, core, { z }]) => {
  const n = 20_000;
  const pad = (head, fill, tail = "!") => (head + fill.repeat(n)).slice(0, n - tail.length) + tail;
  const T = "2026-01-01T00:00:00.";
  // Cada patrón aprobado, con textos que lo recorren entero antes de fallar.
  const cases = [
    ["name", z.string().regex(core.WIDGET_OPTION_PATTERNS.name), [pad("", "a"), pad("a", "_")]],
    ["date", z.iso.date(), [pad("2026-01-01", "1"), pad("", "9")]],
    ...[false, true].flatMap((offset) => [false, true].map((local) => [`datetime offset=${offset} local=${local}`, z.iso.datetime({ offset, local }), [pad(T, "1"), pad(T, "1", "+0")]])),
  ];
  const base = JSON.parse(require("node:fs").readFileSync("../core/fixtures/page/v1-five-widgets.json", "utf8"));
  const v1 = m.kpiCard.versions[1];
  const time = (raw, reg) => {
    const out = [];
    let seen = "";
    for (let i = 0; i < 5; i += 1) { const t = performance.now(); const r = w.validatePageWidgets(raw, reg); out.push(Math.round(performance.now() - t)); if (i === 0) { if (r.ok) throw new Error("debía fallar"); const first = r.problems.slice(0, 2).map((p) => `${p.path} ${p.reason}`); seen = `${r.problems.length} problemas: ${first.join(", ")}`; } }
    return `${Math.min(...out)} a ${Math.max(...out)} ms (${seen})`;
  };
  const registryWith = (options) => {
    const reg = w.createWidgetRegistry();
    for (const d of m.MOCK_WIDGETS) reg.register(d.manifest.type === "kpi-card" ? { ...d, versions: { 1: { ...v1, ...m.labelled(options) } } } : d, "catalog");
    return reg;
  };
  for (const [name, schema, texts] of cases) {
    const reg = registryWith(z.strictObject({ v: z.array(schema).max(500).default([]) }));
    const raw = structuredClone(base);
    // 50 textos de 20.000 caracteres: la página queda justo bajo 1 MiB.
    raw.widgets[0].options = { v: Array.from({ length: 50 }, (_, i) => texts[i % texts.length]) };
    console.log(`${name}: ${JSON.stringify(raw).length} bytes, ${time(raw, reg)}`);
  }
  // Una página de 200 widgets, cada uno con todos los patrones aprobados a la vez.
  const all = z.strictObject(Object.fromEntries(cases.map(([name, schema], i) => [`p${i}`, schema.nullable().default(null)])));
  const reg = registryWith(all);
  const raw = structuredClone(base);
  const one = raw.widgets[0];
  raw.widgets = Array.from({ length: 200 }, (_, k) => ({ ...structuredClone(one), id: `w${k}`, layout: Object.fromEntries(Object.entries(one.layout).map(([bp, l]) => [bp, { ...l, x: 0, y: k * l.h }])), options: Object.fromEntries(cases.map(([, , texts], i) => [`p${i}`, texts[k % texts.length].slice(-740)])) }));
  console.log(`200 widgets, ${cases.length} patrones cada uno: ${JSON.stringify(raw).length} bytes, ${time(raw, reg)}`);
  // Para comparar: el patrón del grave, que ya no pasa la definición, con 26 caracteres.
  const evil = z.string().regex(/^(a+)+$/);
  const t = performance.now(); evil.safeParse("a".repeat(25) + "!"); console.log(`/^(a+)+$/ con 26 caracteres, fuera del contrato: ${Math.round(performance.now() - t)} ms`);
});'
```

**Rojo sin el arreglo.** Con `formatProblem` sin efecto, fallan doce casos de `suite.test.ts`, entre
ellos `/^(a+)+$/`; sin la regla de toda expresión, el caso que la simula; sin la entrada de
`template_literal`, su caso.

### Los ocho menores

| #   | Cómo quedó                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Caso que da rojo sin el arreglo                                                                                                                                     |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `option_without_default` pregunta si la clave puede faltar en lo que recibe el componente (`_zod.optout`), no qué nodo va afuera                                                                                                                                                                                                                                                                                                                                                                                                                               | Tres en `suite.test.ts`: `.optional().nullable()`, una unión con rama optativa y `.optional().readonly()`                                                           |
| 2   | `bad_default` revisa cada valor por defecto, en cualquier nivel, con el camino de su opción (`/versions/1/options/cols/*/w`)                                                                                                                                                                                                                                                                                                                                                                                                                                   | «un valor por defecto anidado que no pasa su esquema»                                                                                                               |
| 3   | `type_upgrade_failed` culpa a la conversión que rompió. Un problema dentro de un widget convertido es de su conversión; un hijo que pierde su área (`layout.parent`) es de la conversión de su padre; lo que no tiene dueño claro (un tope del documento entero) va a todos los convertidos. No se valida la página una vez por widget: con 200 serían 200 validaciones                                                                                                                                                                                        | Dos en `page.test.ts`: dos tipos que suben con una conversión rota, y un contenedor que deja a un hijo sin su área junto a otro widget que sube bien                |
| 4   | El paso 3 de la suite valida cada ejemplo en su versión, sin convertir (`validatePageWidgetsInVersion`, fuera del índice del paquete); la conversión es del paso 4. Un problema fuera de las partes y las variables va al ejemplo entero, sin una ruta que el arnés no tiene. Cada caso de `suite.test.ts` tiene un solo problema, y la prueba lo comprueba                                                                                                                                                                                                    | «upgrade_failed: la conversión lanza», que ahora da un solo problema                                                                                                |
| 5   | `reserved_shape`: un nodo que no es `optionFieldRef()` ni `optionVariableRef()` no puede aceptar `{ kind: "field", field }` ni `{ kind: "variable", name }`, y un nodo marcado como referencia tiene que ser el de la función, sin cambios. Exacto en `kind` y en las claves de un mapa (se prueban los textos); conservador en el otro texto de un objeto (cualquier nodo que pueda aceptar un texto). Un mapa de textos libres queda fuera: acepta `{ kind: "field", field: "field" }`. Una opción `z.unknown()` o `z.any()` también: acepta cualquier valor | Cinco en `suite.test.ts`, entre ellos el `sort` de la revisión, un mapa de textos y `z.unknown()`; y uno que pasa: con otra clave obligatoria no es forma reservada |
| 6   | Las áreas de una opción exigen que la clave tenga el patrón de los nombres                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | «áreas de una opción cuya clave no tiene el patrón de los nombres»                                                                                                  |
| 7   | `mockHarness` lee `UPDATE_SCHEMAS=1` y escribe las copias que faltan (`writeMissingFrozen`), sin pisar ninguna; recibe el ambiente y la carpeta, y la prueba escribe en una carpeta temporal que borra                                                                                                                                                                                                                                                                                                                                                         | «con UPDATE_SCHEMAS=1 el arnés escribe las copias que faltan, y nunca pisa una»                                                                                     |
| 8   | El valor por defecto queda como dato. Ver abajo                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | «un valor por defecto escrito como función corre al registrar, nunca al validar»                                                                                    |

**El menor 8, sin adornos.** Desde afuera no se puede saber si `.default()` recibió un valor o una
función: Zod la guarda en un cierre, y `.default(1)` y `.default(() => 1)` dejan la misma
definición. Cualquier detección sería una heurística. Lo que se hizo:

- El registro guarda su propia copia del esquema (`copyOptionSchema`), nodo por nodo, armada con el
  mismo constructor de cada nodo de Zod. El valor por defecto se lee **una vez**, al registrar, se
  copia como JSON y queda como dato: cada uso recibe su propia copia.
- La función del autor **no se rechaza**: corre unas pocas veces al revisar y registrar la
  definición, y nunca más. Si lanza ahí, la definición no pasa (`cannot_freeze`, caso «un valor por
  defecto que lanza al revisarlo»). Si lanzaría
  después, ya no importa: la prueba la rompe a propósito después de registrar, y la validación da
  lo mismo y no lanza.
- `checkWidgetDefinition` comprueba que la copia se congele igual que el original (el JSON Schema y
  las reglas). Si no, `options_not_plain` con `detail: "cannot_copy"`: si una versión de Zod arma un
  nodo distinto desde su definición, el tipo no entra, en vez de validar otra cosa en silencio. El
  caso real que existe hoy es `z.base64()`, cuyo JSON Schema no sale de su definición; no está
  aprobado, así que no llega. La prueba de «todo lo que Zod ofrece» copia el resto y compara.

### Las diez reglas sin caso (once)

La revisión contó diez; son once. Cada una tiene ahora su caso, y la mutación que la quita da rojo
(tabla completa, abajo):

- el `too_few` de una ranura, la forma adicional obligatoria y las ranuras de una forma adicional
  (`page.test.ts`);
- la referencia a un campo en un widget sin datos (`page.test.ts`);
- los detalles `coerce`, `rewrite` y `recursive` de `options_not_plain`, y el que era
  `regex_flags`, que ahora es «un patrón aprobado con banderas» (`suite.test.ts`);
- el tope de eventos, una conversión que no es función y la versión sobre el tope
  (`suite.test.ts`).

Y otras que la revisión no contó y tampoco tenían caso: los detalles `catch`, `prefault` y
`not_json` (una fecha y un mapa de JavaScript), `cannot_freeze`, y los dos topes de `valueLabels`
(cuántas listas y cuántos valores por lista).

### Tres observaciones que eran del contrato

**El registro guardaba la definición por referencia.** Decidido: copia propia. Cambiarlo después
habría cambiado qué valida cada página guardada. `register` guarda `copyWidgetDefinition`: los
datos copiados y congelados, y el esquema de cada versión copiado nodo por nodo. La carga y las
conversiones son código y se guardan las mismas funciones, en una lista que no cambia. Es el mismo
mecanismo del menor 8. Caso: «cambiar la definición después de registrarla no cambia lo que se
valida» (cambia una ranura, la lista de un `enum` y la versión entera).

**Un nombre de tipo no llevaba prefijo de autor.** Decidido: el espacio se reserva dentro del
patrón del documento, que no se toca (está en main), y se decide por el nombre solo:

- lo que no empieza con `x-` es del catálogo, también lo que el catálogo sume más adelante;
- un tipo de afuera se llama `x-<autor>-<tipo>` (`WIDGET_EXTERNAL_TYPE_PATTERN`: autor de 1 a 16
  letras y números, empezando con letra).

Así un tipo de afuera nunca choca con uno futuro del catálogo, y una página guardada con uno nunca
se lee con el otro, que era lo grave: sin espacio, desinstalar el de afuera y sumar uno del
catálogo con el mismo nombre leía las páginas con otro esquema. Lo comprueban dos lugares:

- `register(definition, origin)`: quien arma el registro dice de dónde viene cada paquete
  (`"catalog"` o `"external"`), sin valor por defecto. Un nombre que no es de su espacio da
  `validation_failed` con `reserved_type_name` en `/manifest/type`.
- la suite saca el espacio del nombre: un `x-medidor` sin autor no la pasa.

Lo que no se comprueba solo: que un tercero que llame a su tipo `medidor` lo registre como de
afuera. Eso lo sabe la instalación (tarea 9), no el contrato. Casos: tres en `registry.test.ts`
para los que no entran, dos para los que sí, y uno en `suite.test.ts`.

**Las etiquetas de los valores de una lista cerrada no tenían dónde declararse.** Decidido:
`valueLabels`, en el mismo lugar y con la misma forma que `optionLabels`, fuera de la copia
congelada (corregir una etiqueta no pide versión). Por camino de la opción y valor, cada una en es
y en, nunca como texto suelto: `{ format: { currency: { es: "Moneda", en: "Currency" } } }`. Es
**obligatoria desde ya**, una por cada valor de cada `z.enum` y `z.literal`, ninguna de más
(`missing_label`, `unknown_label` en `/versions/N/valueLabels/<camino>/<valor>`), porque exigirla
después sí rompería todos los tipos escritos. Los valores de una referencia no llevan: la
referencia es una sola opción. `describeWidget` la entrega al panel de F3 y al agente.

### Lo que no se tocó

- Las copias congeladas de los nueve tipos de mentira no cambiaron: ninguno usaba un patrón fuera
  de la lista, y `valueLabels` no va en la copia.
- `pnpm-lock.yaml`: sin cambios en esta ronda. `core` suma un archivo y una línea de su índice.

### Las mutaciones

Cada fila quita un arreglo o una regla, corre las pruebas de `@mixto/widgets` y vuelve el archivo
a la punta con `git checkout` (al final, `git status` limpio). Es la tabla de esa ronda; la de hoy
está en «Segunda revisión»:

| Qué se quita                                          | Pruebas que fallan |
| ----------------------------------------------------- | ------------------ |
| menor 1: la clave puede faltar                        | 3 de 166           |
| menor 2: valor por defecto anidado                    | 1 de 166           |
| menor 3: culpar a la conversión que rompe             | 2 de 166           |
| menor 4: el paso 3 no convierte                       | 1 de 166           |
| menor 5: formas reservadas                            | 6 de 166           |
| menor 6: la clave de un área con el patrón            | 1 de 166           |
| menor 7: UPDATE_SCHEMAS                               | 1 de 166           |
| menor 8: el valor por defecto queda como dato         | 1 de 166           |
| observación: el registro guarda una copia             | 3 de 166           |
| grave 2: patrones aprobados                           | 1 de 166           |
| grave 2: formatos aprobados                           | 12 de 166          |
| grave 2: templateLiteral                              | 1 de 166           |
| regla: too_few de una ranura                          | 1 de 166           |
| regla: forma adicional obligatoria                    | 1 de 166           |
| regla: ranuras de una forma adicional                 | 1 de 166           |
| regla: campo en un widget sin datos                   | 1 de 166           |
| regla: detalle coerce                                 | 1 de 166           |
| regla: detalle rewrite                                | 1 de 166           |
| regla: banderas (antes regex_flags)                   | 1 de 166           |
| regla: detalle recursive                              | 1 de 166           |
| regla: tope de eventos                                | 1 de 166           |
| regla: conversión que no es función                   | 1 de 166           |
| regla: versión sobre el tope                          | 1 de 166           |
| regla: espacio de nombres                             | 4 de 166           |
| regla: etiquetas de valores                           | 1 de 166           |
| regla: copia que no sale igual                        | 1 de 166           |
| regla: detalle catch                                  | 1 de 166           |
| regla: detalle prefault                               | 1 de 166           |
| regla: detalle not_json (fecha)                       | 1 de 166           |
| regla: detalle not_json (mapa)                        | 1 de 166           |
| regla: cannot_freeze                                  | 1 de 166           |
| grave 2: ninguna dirección aprobada                   | 2 de 166           |
| menor 5: una opción unknown acepta cualquier valor    | 1 de 166           |
| menor 5: una opción any acepta cualquier valor        | 1 de 166           |
| menor 5: otra clave obligatoria no es forma reservada | 2 de 166           |
| regla: tope de listas con etiquetas de valores        | 1 de 166           |
| regla: tope de valores con etiqueta                   | 1 de 166           |

Son 37 filas, y las 37 dan rojo. En una primera corrida, con 156 pruebas, la fila de toda
expresión regular no daba rojo: hoy Zod no pone ninguna fuera de un formato, y ningún caso llegaba
ahí. Se sumó el caso que la simula («una expresión regular fuera de un formato tampoco pasa») y se
corrió todo otra vez. Las once últimas filas son de una tercera tanda, después de la revisión
del asesor: la dirección, `z.unknown()` y `z.any()`, el lado negativo de la forma reservada, y los detalles y
topes que no tenían caso. El guion de las mutaciones va en el cuerpo.

### Observaciones que quedan para después

Van en «Para las tareas que siguen»: las conversiones no se congelan; `resolveWidgetOptions` se
traga cualquier error y `optionProblems` solo `RangeError`; el plazo de carga de la suite; las
formas adicionales con nombre fijo; y qué recibe el componente.

## Segunda revisión

Revisó Fable 5.2 con esfuerzo alto, el 2026-11-26, sobre `8e43bde`. Hizo la revisión entera y llegó
a su tope antes de los arreglos; los hizo una tercera ronda el mismo día (Opus 5.5 con esfuerzo
alto). Lo de las secciones anteriores sigue valiendo, salvo lo que esta corrige.

**El veredicto, tal como está en su informe:** «Aprobado con cambios, y todavía no entra a main: las
tres decisiones del contrato y la lista cerrada de patrones se sostienen, pero dos frases del
resumen no son ciertas hasta cerrar los dos graves.» Los cambios que pidió, como reglas concretas:

1. La copia que valida no lleva ninguna función del autor (grave 1).
2. Los tipos de nodo de un esquema de opciones son una lista cerrada (grave 2), como ya lo son los
   patrones.
3. `register` rechaza un `origin` que no es de la lista (menor 3).
4. Las claves de un mapa de lista cerrada llevan etiqueta en `valueLabels` (menor 4), antes del
   primer widget real.
5. El ADR dice qué texto rige (menor 6).

Las cinco se cumplen. El resumen que vale es el del cuerpo, y «Resumen aprobado» se
corrigió para decir lo mismo.

### El patrón que se repetía, y la causa

Tres veces seguidas una revisión encontró algo que se colaba porque el contrato decidía con una
lista de lo prohibido: la copia congelada (todo lo que la lista no nombraba pasaba), los patrones de
texto, y ahora los tipos de nodo (`NOT_PLAIN`: `z.success()` pasaba) y las funciones del autor que
sobrevivían en la copia del registro (un `error` escrito como función, o un `when` o un `fn` con el
mismo texto que los de Zod, porque `isZodOwn` comparaba textos). Arreglar esos dos casos y esperar
el cuarto habría sido un parche. Se cambió la causa, con dos reglas.

### Regla 1: todo con lista de lo permitido

`OPTION_NODES`, en `manifest.ts`, es la lista cerrada de los nodos que un esquema de opciones puede
tener, y `WIDGET_OPTION_NODES` la exporta en datos (tipo de nodo → campos). Es lo que produce un
esquema llano con lo aprobado en Zod 4.6.7, y nada más:

- **Nodos:** `string`, `string/date`, `string/datetime`, `number`, `number/safeint`, `boolean`,
  `null`, `never`, `enum`, `literal`, `array`, `tuple`, `record`, `object`, `union`,
  `union/discriminated`, `default`, `optional`, `nullable`, `readonly` y `nonoptional`. **Revisiones:**
  `min_length`, `max_length`, `length_equals`, `greater_than`, `less_than`, `multiple_of` y `regex`.
  El tipo de nodo es el `type` de Zod, con el formato si lo tiene; una revisión solo vale en la lista
  de su nodo (las de texto en un texto, las de número en un número, las de largo en una lista).
- **Campos:** cada nodo dice cada campo que su definición puede tener y lo que puede valer: uno de
  unos valores (`type`, `check`, `format`, `precision: null`, `inclusive: false` de una unión
  discriminada), un número finito, un sí o no, un texto, las entradas de un `enum`, los valores de un
  `literal`, un patrón de la lista de ese lugar, un nodo hijo, una lista de nodos, las opciones de
  un objeto, el `never` de un objeto estricto, o el valor por defecto como JSON.
- **Lo que no está da `options_not_plain` con su camino**: un nodo, con `detail: "node"` y
  `params.node` (`success`, `intersection`, `union/exclusive`, `unknown`…); un campo, con
  `detail: "field"` y `params.field`; un valor, con `detail: "value"` y `params.field`. Lo ya
  conocido conserva su nombre (`transform`, `refine`, `rewrite`, `coerce`, `catch`, `prefault`,
  `recursive`, `not_json`, `not_strict`, `pattern`, `format`): esos nombres solo nombran, no
  deciden. Un problema por nodo, el primero, con los campos en orden alfabético.
- **El constructor también es de la lista.** La misma definición con otro constructor valida otra
  cosa, y ni las reglas ni el JSON Schema lo dicen: `z.stringFormat("date", patrón)` se llama `date`
  y lleva el patrón aprobado, pero es otro constructor y valida con una función. Da `format`; un
  nodo aprobado con otro constructor, `cannot_copy` en su camino.
- **`when`, por identidad.** En Zod 4.6.7, el `when` de las revisiones de largo es una sola función
  de la librería (`_whenHasLength`), la misma en todas. Se compara la función misma, no su texto: un
  `when` del autor con el mismo texto da `value`. El texto de un error (`error`, que Zod siempre
  guarda como función, también para un mensaje escrito como texto) se admite y no se copia:
  `problemsFromZod` no usa el mensaje de Zod (`packages/core/src/documents-problems.ts` no lo lee).
- **Recursión sin `lazy`.** Un objeto que se nombra a sí mismo con un getter, la forma de Zod 4 de
  la recursión, da `recursive` en el camino donde se repite; antes desbordaba o pasaba.

Decidido, fuera de la lista:

- **`intersection`.** La página la leía mal (menor 1) y el catálogo no la pide. Sacarla cierra el
  menor 1.
- **`z.xor()`** (una unión que exige una sola rama) y los mapas parciales o que dejan pasar claves
  (`z.partialRecord`, `z.looseRecord`): no los pide ningún tipo.
- **`z.any()` y `z.unknown()`.** Aceptan cualquier valor, también una referencia. Antes daban
  `reserved_shape`; ahora no están en la lista y dan `options_not_plain` con `node`. Dejar en la
  lista algo que siempre se rechaza no tenía sentido.

**La prueba que cuida la lista no la enumera a mano.** «El esquema con todo lo aprobado pasa, y usa
cada nodo y cada campo de la lista cerrada» arma un esquema con cada nodo y cada campo aprobados,
comprueba que pasa la definición y compara los campos que de verdad trae cada definición con
`WIDGET_OPTION_NODES`. Si una versión de Zod suma un campo a uno de esos nodos, el esquema deja de
pasar (campo desconocido); si cambia un nombre o deja de ponerlo, la comparación falla. Un nodo que
Zod sume no lo usa nadie todavía y no pasa: está fuera de la lista sin que nadie lo nombre.

### Regla 2: ningún código del autor alcanzable desde lo que valida

Se hizo lo robusto: **el registro arma su validador desde la copia congelada**, que es datos.

- `readOptionRules` lee el esquema del autor una vez contra la lista, y saca sus reglas (las de
  `optionRules` en la copia congelada, ahora con el `.meta()` aprobado). Ninguna función pasa a las
  reglas.
- `optionSchemaFromRules` arma el esquema desde las reglas, nodo por nodo, con el constructor de la
  lista y la definición copiada de los datos. Las únicas funciones que quedan son las que la
  librería pone al armar cada nodo. El valor por defecto queda como dato, y cada uso recibe su copia.
- `reviewWidgetDefinition` revisa la definición y devuelve lo revisado: el manifiesto y cada versión
  como salieron de sus esquemas, y las reglas de cada esquema de opciones. Todo lo demás de la
  revisión (formas reservadas, valores por defecto, la clave que puede faltar, etiquetas, áreas) se
  mira sobre el esquema armado. El registro guarda eso (`copyWidgetDefinition`) y no lee la
  definición otra vez: lo que se revisó es lo que valida. Antes revisaba el original y guardaba otra
  copia, hecha después (una observación de la revisión).
- El registro valida con un esquema armado una vez por versión, que no sale de él
  (`parseOptions`). `validatePageWidgets`, `resolveWidgetOptions` y la suite validan por ahí.
- Lo que el armado da, leído otra vez, tiene que dar las mismas reglas; si no, `cannot_copy`. Con Zod
  4.6.7 siempre da las mismas: el caso lo simula con un constructor que cambia un máximo al armar.

Lo que esto asegura, ni más ni menos: **al validar una página no corre código del autor, salvo sus
conversiones, con un widget en versión vieja.** Al revisar y registrar sí corre: un valor por
defecto escrito como función y una opción escrita como getter se leen una vez por revisión. La suite
lee otra vez al congelar cada versión.

Las pruebas, en `registry.test.ts`:

- «ninguna función del esquema del autor se alcanza desde lo que valida el registro»: recorre todo
  lo alcanzable por propiedades (valores y getters) desde el esquema del autor y desde el que entrega
  el registro, y ninguna función del autor está en los dos. Las de la librería (lo que exporta Zod, y
  su `when`) se excluyen por identidad, no por nombre.
- «la función de error del autor no se llama al validar» y «una función del autor que lanza no hace
  lanzar a la revisión de la página»: van por `validatePageWidgets`, porque un cierre no se ve
  recorriendo propiedades.

### Cómo quedó cada grave

| Grave                                          | Cómo quedó                                                                                                                                               |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Código del autor corre al validar           | Cerrado en la causa: el validador sale de las reglas congeladas (regla 2). `isZodOwn`, `RULES_IGNORED` y la copia nodo por nodo del original se borraron |
| 2. `z.success()` pasa, y es una transformación | Cerrado en la causa: lista de lo permitido por tipo de nodo, campo y valor (regla 1). `NOT_PLAIN` se borró; queda solo como nombres de los detalles      |

### Los seis menores

| #   | Cómo quedó                                                                                                                                                                                          | Caso que da rojo sin el arreglo                                                                                                                             |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `intersection` fuera de la lista: da `options_not_plain` con `node`                                                                                                                                 | «una intersección» (`suite.test.ts`)                                                                                                                        |
| 2   | Un objeto estricto sin la otra clave no acepta la referencia: no es forma reservada                                                                                                                 | «un objeto estricto con kind y sin la otra clave no es una forma reservada»                                                                                 |
| 3   | `register` rechaza un espacio que no es de `WIDGET_ORIGINS` (`validation_failed`, `unknown_widget_origin`), y `typeNameProblems` no da nada por catálogo por descarte                               | «un espacio que no es de la lista no entra», con `undefined`, `"externo"` y `"External"`                                                                    |
| 4   | Las claves de un mapa de lista cerrada llevan etiqueta en `valueLabels`, en el camino del mapa                                                                                                      | «missing_label: una clave de un mapa de lista cerrada sin etiqueta»                                                                                         |
| 5   | El comentario de `widget-option-patterns.ts` ya no nombra formatos: apunta a `WIDGET_OPTION_FORMATS`                                                                                                | «el comentario de los patrones de core no nombra formatos: apunta a la lista». Es una prueba de texto: ninguna comprobación mira los comentarios del código |
| 6   | «Resumen aprobado» corregido donde contradecía el código (el tercero, el prefijo de autor, `valueLabels`, y los paréntesis «todavía», «falta cerrar» y «grave abierto»); lo corregido va en cursiva | No tiene prueba: es texto. Lo comprobé leyéndolo contra el código                                                                                           |

### La copia propia: las tres observaciones y `get`

| Observación                               | Cómo quedó                                                                                                                                                                                                                                          | Caso que da rojo sin el arreglo                                                |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| La copia sin congelar los datos           | Manifiesto, declaraciones, versiones y conversiones congelados                                                                                                                                                                                      | «lo que entrega get no deja cambiar lo que se valida»                          |
| Las conversiones guardadas por referencia | Se guarda una lista propia y congelada de las mismas funciones                                                                                                                                                                                      | «cambiar las conversiones después de registrar no cambia cómo sube una página» |
| El valor por defecto sin copiar           | Cada uso recibe su propia copia del dato                                                                                                                                                                                                            | «cada uso del valor por defecto recibe su propia copia»                        |
| `get()` deja cambiar lo que se valida     | Lo que se valida no sale del registro. `get` y `require` dan la definición congelada, y cada lectura de `options` arma un esquema nuevo: cambiar uno (una entrada, o `safeParse` reemplazado) no cambia lo que se valida ni lo que lee el siguiente | «lo que entrega get no deja cambiar lo que se valida»                          |

Congelar el esquema de Zod no servía: Zod 4.6.7 arma sus métodos al primer uso, y un esquema
congelado ya no se puede usar (medido: `safeParse` lanza `TypeError`). Por eso lo que valida queda
dentro del registro, y lo que sale es una copia.

Las demás observaciones de la revisión: nada ata a un autor a su prefijo (lo cuida la instalación,
tarea 9); una página con un tipo de afuera no instalado (tarea 5); `z.literal(1)` y `z.literal("1")`
en el mismo camino comparten una etiqueta (queda así: la etiqueta es por texto).

### Pruebas que cambiaron a propósito

- «todo lo que Zod ofrece para JSON se puede congelar y copiar igual» se reemplazó por «el esquema
  con todo lo aprobado pasa, y usa cada nodo y cada campo de la lista cerrada» y «el esquema armado
  desde las reglas dice y valida lo mismo que el original» (las mismas reglas, el mismo JSON Schema y
  las mismas respuestas con 16 valores). Lo que no está aprobado ya no se copia.
- «de todo eso, lo que no es un patrón ni un formato aprobado pasa la definición» se borró: exigía
  que `intersection` y `z.xor()` pasaran, y ahora no pasan (dos casos nuevos).
- «una expresión regular fuera de un formato tampoco pasa» es ahora «un campo planta en un nodo
  aprobado, aunque sea una expresión, no pasa»: da `field` con `pattern`, no `pattern`. Una
  expresión solo puede ir en un campo `pattern` de la lista.
- «una copia que no sale igual que el original no pasa la definición (cannot_copy)» es «un nodo
  aprobado con otro constructor no pasa la definición»: el problema va en `/versions/1/options/flag`,
  no en `/versions/1/options`. La parte de `z.base64()` se borró: no se copia lo que no se aprueba.
- «la copia congelada cambia con lo que el JSON Schema no dice» probaba el protocolo y el dominio de
  una URL, el algoritmo de un JWT y las banderas de un correo: ninguno se puede congelar ya. Queda la
  propiedad con algo aprobado: si una revisión corta las demás (`abort`).
- «un formato de solo patrón congela su patrón, con banderas» se borró: `z.stringFormat` ya no pasa
  (dos casos nuevos).
- «un valor por defecto que lanza al revisarlo»: el problema va en `/versions/1/options/goal`.
- Los dos `reserved_shape` de `z.unknown()` y `z.any()` son `options_not_plain` con `node`.
- El caso `frozen_mismatch` que cambiaba una dirección web por una fecha cambia una fecha y hora por
  una fecha: la dirección ya no se congela.
- La copia de `table` (`table.v1.json`) se escribió otra vez: sus reglas llevan el `.meta()` de la
  referencia. Las otras siete no cambiaron (la suite las compara sin mirar el orden de las claves).

### Las mutaciones

Cada fila quita un arreglo o una regla, corre las pruebas de `@mixto/widgets` y vuelve el archivo a
la punta con `git checkout` (al final, `git status` limpio). Reemplaza la tabla de «Cambios después
de la revisión»: varias de sus filas mutaban código que ya no existe. El guion va en el cuerpo.

| Qué se quita                                                    | Pruebas que fallan |
| --------------------------------------------------------------- | ------------------ |
| regla 1: un tipo de nodo fuera de la lista                      | 21 de 186          |
| regla 1: un campo fuera de la lista                             | 4 de 186           |
| regla 1: un valor fuera de la lista                             | 9 de 186           |
| regla 1: el constructor de la lista                             | 2 de 186           |
| regla 1: el when de Zod, por identidad                          | 1 de 186           |
| regla 1: intersection entra (menor 1)                           | 2 de 186           |
| regla 1: recursión con un getter                                | 1 de 186           |
| regla 2: el validador sale del esquema del autor                | 3 de 186           |
| regla 2: get entrega el esquema del autor                       | 3 de 186           |
| menor 2: objeto estricto sin la otra clave                      | 1 de 186           |
| menor 3: register acepta un espacio desconocido                 | 3 de 186           |
| menor 3: typeNameProblems da catálogo por descarte              | 3 de 186           |
| menor 4: claves de un mapa sin etiqueta                         | 1 de 186           |
| menor 5: el comentario de core nombra la dirección              | 1 de 186           |
| observación: la copia sin congelar los datos                    | 1 de 186           |
| observación: las conversiones por referencia                    | 10 de 186          |
| observación: el valor por defecto sin copiar                    | 1 de 186           |
| observación: get da el mismo esquema cada vez                   | 1 de 186           |
| observación: el registro guarda una copia                       | 8 de 186           |
| menor 1 (primera): la clave puede faltar                        | 3 de 186           |
| menor 2 (primera): valor por defecto anidado                    | 1 de 186           |
| menor 3 (primera): culpar a la conversión que rompe             | 2 de 186           |
| menor 4 (primera): el paso 3 no convierte                       | 1 de 186           |
| menor 5 (primera): formas reservadas                            | 4 de 186           |
| menor 5 (primera): otra clave obligatoria no es forma reservada | 1 de 186           |
| menor 6 (primera): la clave de un área con el patrón            | 1 de 186           |
| menor 7 (primera): UPDATE_SCHEMAS                               | 1 de 186           |
| grave 2 (primera): patrones aprobados                           | 7 de 186           |
| grave 2 (primera): banderas del patrón                          | 1 de 186           |
| detalle: templateLiteral                                        | 1 de 186           |
| detalle: coerce                                                 | 1 de 186           |
| detalle: rewrite                                                | 1 de 186           |
| detalle: refine                                                 | 1 de 186           |
| detalle: recursive (lazy)                                       | 1 de 186           |
| detalle: catch                                                  | 1 de 186           |
| detalle: prefault                                               | 1 de 186           |
| detalle: not_json (fecha)                                       | 1 de 186           |
| detalle: not_json (mapa)                                        | 1 de 186           |
| detalle: not_strict (mapa que deja pasar)                       | 1 de 186           |
| detalle: cannot_freeze                                          | 1 de 186           |
| regla: too_few de una ranura                                    | 1 de 186           |
| regla: forma adicional obligatoria                              | 1 de 186           |
| regla: ranuras de una forma adicional                           | 1 de 186           |
| regla: campo en un widget sin datos                             | 1 de 186           |
| regla: tope de eventos                                          | 1 de 186           |
| regla: conversión que no es función                             | 1 de 186           |
| regla: versión sobre el tope                                    | 1 de 186           |
| regla: espacio de nombres                                       | 7 de 186           |
| regla: etiquetas de valores                                     | 2 de 186           |
| regla: tope de listas con etiquetas de valores                  | 1 de 186           |
| regla: tope de valores con etiqueta                             | 1 de 186           |
| red: la copia leída otra vez da las mismas reglas               | 1 de 186           |

Son 52 filas, y las 52 dan rojo con 186 pruebas. La última fila no tenía caso en la primera corrida: con Zod 4.6.7 no hay forma de llegar ahí. Se sumó el caso que simula una versión de Zod que arma distinto, y se corrió todo otra vez.

### Lo medido

Dentro del turno, cinco corridas por fila, registrando 500 tipos con el mismo esquema de opciones
(el guion va en el cuerpo):

| Qué se registra                                       | Antes (`8e43bde`) | Ahora        |
| ----------------------------------------------------- | ----------------- | ------------ |
| 500 tipos con las opciones de `kpi-card`              | 48 a 66 ms        | 49 a 67 ms   |
| 500 tipos con las opciones de `chart-spec` (la mayor) | 207 a 232 ms      | 253 a 278 ms |

El costo nuevo es armar el esquema desde las reglas y leerlo otra vez para compararlo. Pasa una vez
por tipo, al arrancar la app: no pesa. Validar una página no cambia de orden: el esquema que valida
es el mismo tipo de objeto de Zod que antes, armado una vez por versión.

Validar páginas, con los dos comandos de este ADR (con el módulo de Zod importado), cinco corridas:

| Qué se valida                                           | Antes        | Ahora        |
| ------------------------------------------------------- | ------------ | ------------ |
| Cada patrón aprobado, 50 textos de 20.000 (1.002.896 B) | 5 a 15 ms    | 6 a 14 ms    |
| 200 widgets con los seis patrones a la vez (992.572 B)  | 13 a 15 ms   | 13 a 15 ms   |
| La lista de 500 × 500 números (503.748 B)               | 147 a 172 ms | 159 a 179 ms |

Las mismas cifras, dentro del ruido de la máquina.

### Lo que se supone

- **Que Zod sigue en 4.6.7** (fija en el `package.json`). Una versión nueva que sume un campo o un
  nodo a lo aprobado hace que ningún tipo que lo use pase la definición: rojo, nunca silencio. Si
  deja de usar una sola función para `when`, ninguna revisión de largo pasa: rojo.
- **Que armar un nodo desde su definición la deja igual.** Si una versión de Zod la cambia, el tipo
  da `cannot_copy`.
- **Que cada widget usa la misma copia de Zod que `@mixto/widgets`.** Los constructores de la lista
  son los de esa copia. Un esquema armado con otra (la de CommonJS, con `require("zod")`, o una
  versión distinta) da `cannot_copy`: rojo, nunca silencio. Medido: con `require("zod")` desde
  `tsx`, `z.ZodString` no es el mismo, y el tipo no entra. Los comandos de este ADR que antes usaban
  `require("zod")` ahora importan el módulo.

## Tercera revisión

Revisó Fable 5.2 con esfuerzo alto, el 2026-11-26, sobre `97466b8`. Miró solo lo que cambió desde
`8e43bde`. Lo de las secciones anteriores sigue valiendo, salvo lo que esta corrige.

**Veredicto del resumen: aprobado con cambios, hechos en esta ronda.** Las dos reglas de la segunda
revisión se sostienen: no queda ninguna lista de lo prohibido, y el validador armado desde las reglas
valida lo mismo que el esquema del autor. Dos cosas no eran ciertas como estaban escritas, las dos
de mantenimiento, ninguna de la fase:

1. «Hay una prueba por identidad» no probaba nada dentro de las opciones.
2. «Lo que no está da `options_not_plain` con su camino» no valía para lo que la lectura no veía
   ni para lo que lanzaba al leerlo.

### Cambios de la revisión

**Grave 1: la prueba por identidad no entraba en las opciones.** Zod 4.6.7 deja `def.shape` como
getter hasta su primer uso. El recorrido de la prueba anotaba el getter y no leía lo que entrega; el
esquema que da `get` es nuevo en cada lectura, así que solo veía el nodo de arriba. Con la función
`error` del autor copiada al validador (una mutación), la prueba seguía en verde; solo fallaban las
dos de conducta. Ahora el recorrido lee lo que entrega cada getter y comprueba que llegó hasta la
revisión de largo de una opción. Con la misma mutación da rojo.

**Grave 2: leer el esquema del autor podía lanzar, y lo que la lista no veía pasaba.** La misma
causa: la lectura confiaba en la forma de los objetos del autor.

- Hacían lanzar a `checkWidgetDefinition` y a `register`: un Proxy con una trampa que lanza (en la
  raíz, una opción, `_zod`, la definición o el `.meta()`), `def.type` como getter que lanza y 20.000
  `.optional()` anidados (`RangeError`). Solo se atrapaba al leer un campo o una opción.
- Pasaban, y el registro validaba otra cosa que el esquema del autor: `coerce` sin enumerar o
  heredado del prototipo de la definición (el autor aceptaba `"si"` y el registro no), revisiones
  heredadas (un `refine` que el registro no corría) y una opción llamada `__proto__`, que
  desaparecía de las reglas.

Cómo quedó, en `readOptionRules`:

- **Leer un nodo es una frontera.** Todo lo que lanza al leerlo, en cualquier lugar, da
  `options_not_plain` con `cannot_freeze` en el camino del nodo; la raíz, igual. No es un `try` por
  caso: es uno por nodo, alrededor de toda su lectura.
- **La profundidad no quedó cerrada, y esto hay que decirlo como es.** La frontera atrapa la pila
  que se acaba al leer (20.000 niveles dan `cannot_freeze`), pero no es un tope. Medido con
  `register`, de 1.500 a 3.000 niveles de a 100: unos entran y otros dan `cannot_freeze`, sin orden
  (depende de la pila), y con 2.400 `register` lanzó `RangeError` en un paso posterior a la lectura.
  Lo robusto es un tope de profundidad declarado, con su caso. Es una regla del contrato: la decide
  el equipo, y va antes del primer widget real.
- **La definición de cada nodo se lee entera.** Con otro prototipo que el de un objeto llano da
  `cannot_copy`. Una clave `Symbol`, o una que no se enumera, da `field` con su nombre (o el nombre
  ya conocido, como `coerce`). No hay detalles nuevos.
- **Una opción llamada `__proto__` queda en las reglas** como clave propia, y pide su etiqueta como
  cualquier otra.

Los casos, en `suite.test.ts`: cada trampa de Proxy (cinco) en cada lugar del esquema (siete), con la
tabla de lo que da cada una y ninguna caída; un getter que lanza; el esquema de 20.000 niveles; lo
que la lista no puede ver; y `__proto__`. Los cinco fallan sin el arreglo (5 de 191).

### Lo que se juzgó y se sostiene

- **Ninguna lista de lo prohibido.** `REJECTED_DETAILS` y `REJECTED_FIELDS` solo nombran.
  `acceptsText` y `acceptsReference` responden `false` a lo que no nombran, pero recorren el esquema
  ya armado, que solo tiene nodos de la lista: no deciden qué entra.
- **El validador armado valida lo mismo.** Un esquema con cada nodo aprobado y 40.000 valores al
  azar (semilla 607), por el esquema del autor y por `parseOptions`: 0 diferencias en el resultado,
  los datos y los problemas.
- **Al validar no corre código del autor, salvo sus conversiones.** Una conversión que lanza, que es
  `async`, que devuelve un getter o un Proxy que lanzan, o que cambia su entrada, da
  `type_upgrade_failed` y la página que llegó no cambia.
- **Una conversión que cuelga no se puede acotar aquí**, y no hace falta un tope ahora. Es código
  síncrono: dentro del proceso nada lo corta, y un plazo sería un parche. Lo acota quien corre la
  conversión con una página de afuera, aislándola (tarea 5), y quien instala el tipo (tarea 9).
  El contrato ya lo permite sin `contract: 2`: una conversión recibe y devuelve datos, y una
  promesa no pasa.
- **El costo sigue acotado.** Cinco corridas, en el turno: 500 tipos con las opciones de `kpi-card`,
  47 a 66 ms; 500 tipos con una lista de columnas de siete opciones, 144 a 167 ms; una página de
  200 widgets de 55 tipos con 25 columnas cada uno (1.029.932 B), 43 a 66 ms sin errores y 56 a
  61 ms con errores.
- **Ninguna prueba aflojada.** Las cinco pruebas borradas son las de «Pruebas que cambiaron a
  propósito».

Las cifras «186 pruebas» y la tabla de 52 mutaciones de «Segunda revisión» son de antes de esta
ronda: ahora son 191 pruebas, y las mutaciones no se corrieron otra vez.

### Queda abierto (menores)

- Una lista cerrada o un objeto dentro de los elementos fijos de una tupla no piden etiqueta:
  `optionTree` no mira `prefixItems`. Conviene cerrarlo antes del primer widget real, como el menor
  4 de la segunda revisión.
- Una opción de primer nivel llamada `a.b` y la opción `b` dentro de `a` comparten el camino de su
  etiqueta.
- Sin tope de profundidad: entre unos 1.500 y 3.000 niveles un esquema entra, da `cannot_freeze` o
  hace lanzar `RangeError` a `register` (con 2.400), según la pila. Arriba está el detalle.
- Una opción llamada `__proto__`, con su etiqueta escrita como clave propia, pasa la definición, y
  Zod pierde su valor al validar. Con la de `a.b`, pide una lista de lo permitido para los nombres
  de opción.
- Un getter que lanza fuera del esquema de opciones (`versions`, `manifest`, `optionLabels`)
  todavía hace lanzar a `checkWidgetDefinition` (medido). Es la misma clase que el grave 2, un nivel
  más arriba. No se arregló aquí porque pide una razón nueva en `WIDGET_DEFINITION_REASONS` («no se
  puede leer la definición»), que es parte del contrato.

Los tres primeros y el tope de profundidad aprietan el contrato: apretarlos después rompería tipos
ya escritos, así que van antes del primer widget real.

## Nota del 2026-11-26: lo que la tarea 5 decidió

Un tipo no instalado deja guardar y no deja publicar, sin tocar el widget; la página se guarda como
llegó y se convierte al leerla. Los tipos de columna de cada ranura se revisan contra la versión
publicada del dataset (ADR 0159).

## Nota del 2026-11-26 (tarea 9)

Lo que recibe el componente y la revisión de la página widget por widget (`view.ts`) quedaron en el
ADR 0166. El registro de la app sale de la instalación, y un error de la revisión de un widget se
aísla en el visor.
