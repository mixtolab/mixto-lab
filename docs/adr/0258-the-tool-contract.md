# 0258. El contrato de herramienta de los agentes y su suite

Fecha: 27-dic-2026. Estado: vigente. Tarea 1 de F2b. No está entre los contratos que
aprueba el equipo (el registro interno, "Contratos de una sola vez"). Lo marcado como
propuesta no lo pedía el plan.

## Contexto

Una herramienta es una acción que un agente puede pedir: listar datasets, traer filas, guardar un
borrador. Las mismas sirven a la puerta para agentes de afuera (F2b), al analista (F5a) y al
constructor (F5b). El plan pide que se declaren como un conector o un widget, que quien atiende al
agente no nombre ninguna, que respondan con los permisos de quien pregunta y que solo puedan dejar
borradores.

## Decisión

El código vive en `packages/tools` (`@mixto/tools`), que depende solo de `core`.

**1. Una definición** tiene manifiesto, `input` y `output` (Zod), `screen` si la hay, y `run`. El
manifiesto dice nombre, título en es y en, descripción para el agente, clase de efecto, permisos,
topes y qué lista de la salida se puede acortar.

**2. Lo que no se puede declarar.**

- Hay tres clases de efecto: `read_structure`, `read_data` y `write_draft`. No hay una para publicar.
- Los permisos salen de una lista cerrada de cinco. Los de administración no están.
- Un esquema que deja pasar algo que no declara no se registra, a ninguna profundidad. Un valor
  abierto a propósito (un documento de página, que tiene su propia revisión) se marca con
  `openValue`. Se revisa lo que Zod acepta, sin las anotaciones: un nodo cuenta como descrito solo si
  trae una clave que acota el valor (`type`, `enum`, `anyOf` y parecidas), y un diccionario que se
  puede contener a sí mismo, como el de `z.json()`, cuenta como abierto.
- Lo que se entrega (`output` y `screen`) se revisa por sus dos lados. El de entrada muestra un
  objeto que suelta en silencio lo que no declara; el de salida, un valor que entra como texto y sale
  convertido en cualquier cosa (`z.codec`, `.pipe`). De la entrada de la herramienta se revisa lo que
  manda el agente: lo que recibe `run` no viaja.
- Lo que se entrega sale de `run`. En `output` y `screen` no van `.default`, `.prefault` ni `.catch`:
  con ellos, una herramienta que olvida un campo o su lista respondería como si nada, y Zod no
  comprueba el que ponen `.default` y `.catch`. Un `z.promise` tampoco se publica.
- La lista que se acorta se busca en lo que se entrega, que es lo que se corta. Por eso vale una que
  llega como otra cosa y sale como lista.
- Cada campo de la entrada lleva su descripción.

**3. Una llamada pasa siempre por `runTool`.** Lo que es igual para todas está ahí, y una herramienta
no lo puede olvidar:

| Paso               | Qué hace                                                                    | Si falla                                       |
| ------------------ | --------------------------------------------------------------------------- | ---------------------------------------------- |
| Quién llama        | Se lee de nuevo en cada llamada: persona, permisos y ámbito                 | No se ejecuta                                  |
| Turno              | Llamadas por minuto                                                         | `rate_limited`, y se suma a una cuenta         |
| Anotar el comienzo | Quién, qué herramienta y una huella con llave de la entrada. Nunca un valor | No se ejecuta                                  |
| Ámbito y permisos  | El ámbito alcanza y la persona tiene cada permiso, más `agent.use`          | `forbidden`                                    |
| Entrada            | Tamaño y esquema                                                            | `validation_failed`, con la ruta de cada campo |
| `run`              | Con plazo. Se corta aunque la herramienta no haga caso                      | `timeout` o `cancelled`                        |
| Salida             | Se valida, se acorta la lista si no cabe y se avisa el corte con el total   | Error sin detalle                              |
| Anotar el final    | Resultado, duración, filas y de qué datasets salieron                       | Los datos no salen                             |

El turno va antes de la nota. Con el orden contrario, un agente en bucle escribiría dos notas por
cada llamada frenada, sin tope. La que no tiene turno queda registrada en una cuenta por
autorización, herramienta y minuto (`journal.limited`): se ve en la actividad y no crece con cada
llamada.

De lo que devuelve `run` no se cree nada sin revisar: también las filas que dice que entregó (hasta
200, sea cual sea su lista) y de dónde salieron (una clase conocida y un identificador).

**4. La respuesta** es `{ ok, notice, data, cut }` o `{ ok, notice, error }`. Lo que está dentro de
`data` es contenido del espacio y `notice` le dice al agente que lo trate como dato. Eso orienta al
modelo, no protege: la protección es que ninguna herramienta publica, borra ni envía.

**5. Un error** lleva código, motivo, mensaje y una pista: qué corregir, los campos con su ruta o los
nombres parecidos entre los que la persona ve (`closestNames`). Del error original salen solo esos
campos. El mensaje y la pista salen si los escribió la herramienta, con `toolError`. Los de un
servicio pueden traer el nombre que puso una persona o el valor de una fila: en su lugar va un texto
fijo por código. Los problemas y las sugerencias sí llevan nombres, y `notice` los cubre.

**6. Una escritura que falla después de empezar** responde que el borrador pudo quedar guardado y que
hay que leerlo antes de repetir. En la nota queda `uncertain`. Presentarlo como un simple error haría
que el agente escriba dos veces.

**7. La suite, `checkToolContract`,** recibe la herramienta y un arnés que arma un espacio de
prueba. Tiene diez comprobaciones: definición, ejemplos, entradas malas, permisos, otro espacio,
límites, efecto, corte, anotación y fugas. El efecto se comprueba comparando lo guardado antes y
después: una de lectura no cambia nada, y una de borrador cambia solo borradores del espacio de esa
persona. Las fugas se buscan con textos raros puestos en los datos. El corte se comprueba con una
llamada que la fuente retiene (`held`): al cortarla, el trabajo en la fuente tiene que terminar. Es
obligatoria en una herramienta que lee datos, porque una consulta que sigue corriendo cuando ya
nadie la espera se acumula con cada reintento del agente. Un arnés que no deja comprobar nada
también falla.

**8. Lo que la persona ve de un paso** va aparte, en `screen`, y nunca viaja al modelo. Lo pide la
pestaña Agentes; la puerta de F2b no lo usa.

## Propuestas

- Toda llamada pide `agent.use`, además de los permisos de la herramienta.
- La descripción para el agente va en inglés, igual que los mensajes de error de la API. El título,
  que lee una persona, va en los dos idiomas.
- Los nombres van en minúsculas con guion bajo, hasta 48 letras: más estrecho que el protocolo, para
  que valgan en cualquier proveedor.

## Lo que se supone

- La herramienta dice la verdad sobre sus filas y de dónde salieron cuando no declara una lista de
  filas. `runTool` exige que lo diga, pero no puede contarlas.
- Los textos `message` y `hint` de `toolError` los escribe quien hace la herramienta y son fijos. Un
  nombre que escribió una persona va en `suggestions`.
- La herramienta pregunta a los servicios con la persona que recibe. Los servicios no vienen atados a
  ella: si preguntara con otra, lo ataja la suite (marcas `hidden` y `elsewhere`), no `runTool`.
- La marca `masked` de un arnés existe de verdad en los datos. La suite no lo puede saber: por diseño
  no debe verla.
- La especificación del protocolo se leyó el 27-dic-2026 en su versión 2026-07-28: la entrada es un
  objeto, la salida estructurada cumple su esquema, el orden de la lista es estable, y un error de la
  herramienta vuelve como resultado para que el agente se corrija.

## Para las tareas que siguen

- **Dónde van las herramientas:** cada una en su carpeta,
  `apps/web/src/server/agent-tools/<nombre>/`, porque llaman a servicios de la app y ningún paquete
  importa la app. La tarea 3 suma el archivo generado que las junta, como el de los conectores, para
  que agregar una no toque nada más, y suma esa carpeta a las rutas sensibles.
- **Tarea 2:** los ámbitos son `TOOL_SCOPES` y se guarda uno por llave. `caller()` lee la llave y al
  miembro en cada llamada, y lanza `unauthenticated` si venció o se revocó.
- **Tarea 3:** suma una regla en `scripts/`: fuera de `packages/tools`, nadie llama a `run` de una
  definición; todo pasa por `runTool`. Decide también si `$schema` se publica y el tope de tamaño de
  `screen`. `inputSchema` y `outputSchema` de cada `ToolDescription` van tal cual. Se manda `text`,
  que es lo que se midió. Una respuesta con `ok: false` lleva `isError`. Mientras no exista la tarea
  12, el turno se cuenta con lo que ya hay para la entrada (`auth_throttle`) o la puerta no se
  enciende.
- **Tareas 5 a 9:** arnés contra la base de verdad. `snapshot` tiene que resumir todas las tablas
  menos las de borradores y la de llamadas, no una lista de las que se cree que cambian. `held` se
  arma con una fuente que no contesta hasta que la cortan. La paridad con la interfaz y la matriz de permisos van aparte.
- **Tarea 6:** el nivel de salida por conexión y el enmascarado se aplican dentro de la herramienta,
  antes de devolver. La suite los comprueba con las marcas `masked`.
- **Tarea 12:** una llamada que empezó y no terminó es una que se cortó, por ejemplo al reiniciar. El
  límite por día y el general van en `takeTurn`. `journal.limited` suma sobre una sola fila por
  autorización, herramienta y minuto, y la actividad la muestra. Una llamada sin autorización válida no tiene a quién
  anotarse: la puerta la escribe en su registro.
- **F5a y F5b:** el tope de 16 por agente se aplica al elegir cuáles usa cada uno; el registro admite
  200. El costo de cada llamada al modelo lo anota el ciclo, no la herramienta.

## Descartado

- **Que el servidor arme el permiso y los topes por herramienta.** Obligaría a nombrarlas.
- **Quitar en silencio lo que la salida no declara.** Escondería una fuga hasta que alguien la vea.
- **Guardar versiones de cada herramienta, como los widgets.** Ningún documento guardado nombra una:
  el agente vuelve a pedir la lista.
