# 0281. El interruptor, los límites y la actividad de los agentes

Fecha: 28-dic-2026. Estado: propuesta, sin revisar. Tarea 12 de F2b y otro pendiente. Toca rutas sensibles
(`packages/db/src/schema.ts`, `server/agent-door/`, `server/auth/`) y suma la migración 0050. Lo
marcado como propuesta no lo pedía el plan.

## Contexto

La puerta de los agentes (ADR 0262) entra a cualquier espacio donde alguien cree una llave, sin que
un administrador la haya encendido, y lo único que deja de cada llamada son dos líneas en el registro
técnico. El ADR 0262 dejó dicho que la tarea 12 trae el interruptor, apagado de fábrica, antes o junto
con la pantalla de llaves, y que `journal` y `limited` pasan a escribir en una tabla.

## Decisión

**1. El interruptor es del espacio y nace apagado.** Tabla `agent_settings` (una fila por espacio). Sin
fila la puerta está apagada, así que ni un espacio nuevo ni uno que ya existía quedan abiertos sin que
un administrador (`agent.configure`) lo encienda. Cambiarlo deja una fila de auditoría con antes y
después (`agent_settings.changed`).

**2. Se mira en cada llamada, sin guardar la respuesta.** La puerta lo lee después de la llave (quien no
trae una que vale no se entera de si está encendida) y `host.caller()` lo vuelve a leer en cada
llamada, así que apagarlo corta la siguiente aunque el agente siga conectado y su llave siga vigente.
Una llamada que ya corría al apagarlo termina, pero su respuesta no se entrega: antes de anotar el final,
`runTool` pregunta al anfitrión (`ToolHost.holdReply`) y, si el interruptor ya está apagado, la respuesta se
cambia por `agents_off`. La nota queda como **retenida** (`withheld`) con lo que se leyó (filas y datasets) y
el agente recibe el motivo, no una falla interna; si era de escritura, se le dice que el borrador pudo quedar
guardado. No es una falla de anotar: no se loguea como tal.

**Los intentos con la puerta apagada se cuentan.** Cada uno suma a `agent_call_limited` con el motivo
`agents_off`, por autorización y minuto (nunca una fila por intento), y se ve en la pantalla. Así quien apaga
la puerta por un problema ve si el agente sigue insistiendo. Una llave que no vale no se cuenta aquí: sigue su
camino de siempre (ADR 0262).

**3. Un tope de llamadas por autorización en 24 horas.** Tabla `agent_call_window`, una fila por
autorización, con una ventana fija que abre la primera llamada. Se cuenta con una sola sentencia
(`insert … on conflict do update … where calls < tope`) sobre esa fila: dos llamadas a la vez no pasan
del tope y no hace falta un candado ni un plazo. No se usa `auth_throttle` porque su limpieza borra
ventanas de más de una hora. El tope de cada espacio se guarda en `agent_settings.calls_per_day`; vacío
vale `AGENT_CALLS_PER_DAY_DEFAULT` (5000, **propuesta**). El máximo que se puede fijar es un millón.
El tope por minuto de cada herramienta sigue donde estaba (ADR 0258).

**4. Cada llamada queda en `agent_call`.** `journal.start` escribe la fila antes de hacer nada (si no se
puede, la llamada no se hace) y `journal.finish` la completa: resultado, motivo, duración, bytes,
filas, si se cortó, si quedó incierta y de qué datasets y páginas salieron las filas. Una fila sin
resultado es una llamada que se cortó. La fila **nunca** lleva la entrada ni un valor de los datos:
solo la huella con llave (`ADR 0262`) y los identificadores. No lleva llave foránea hacia la
autorización ni hacia la persona: la actividad tiene que seguir legible cuando se borran, y por eso el
nombre de la autorización se copia al escribir la fila. Sí cae con el espacio.

**5. Lo frenado se cuenta, no se escribe.** `journal.limited` suma a `agent_call_limited`, una fila por
autorización, herramienta, motivo (`per_minute` o `per_day`) y minuto. Un agente en bucle no hace
crecer la tabla justo cuando el límite lo frena (ADR 0258).

**6. La actividad se ve en Ajustes → Agentes** (`agent.configure`): el interruptor, el tope, lo frenado
en las últimas 24 horas y la lista de llamadas con filtro por autorización y resultado, paginada con
el mismo cursor de la auditoría (ADR 0077). Una llamada sin resultado se ve como «Sin terminar».

**7. Retención, también por espacio.** `agent_settings.retention_days` (1 a 3650; vacío vale 90, **propuesta**). La
limpieza horaria borra las notas y lo frenado más viejos que el plazo de su espacio, y las ventanas de 24
horas que ya cerraron. Se cambia en la misma pantalla que el tope; el plazo que se acorta borra en la
limpieza siguiente, y uno que se alarga no recupera lo ya borrado.

**8. Las fallas de la puerta antes del protocolo.** `handleAgentDoor` atrapa lo que lanza buscar
la llave, mirar el interruptor o leer el cuerpo, lo anota como `agent.door_failed` (con el
identificador de la petición, que ya trae el registro de la ruta) y responde un 500 con la forma de
las demás respuestas, sin el mensaje del error.

## Lo que se supone

- **El tope diario es por autorización, no por persona:** quien tiene varias llaves tiene un cupo por
  cada una, igual que el límite por minuto (ADR 0262). Un tope por persona o por espacio queda para
  quien lo pida; el interruptor ya corta a todos.
- **Apagar no interrumpe la herramienta que corre**: la deja terminar dentro de su plazo y retiene su
  respuesta. Si el proceso se cae a mitad, la nota queda sin resultado.
- **Los dos valores de partida (5000 llamadas por día y 90 días) son propuestas, y cada espacio los cambia.** Si fallan, no se pierde ni se
  corrompe nada: un tope bajo rechaza llamadas con el tiempo de espera, y una retención corta borra
  actividad vieja (la auditoría de cambios no se toca), nunca datos.
- **Listar herramientas no tiene límite propio** más que el tope diario, que lo cuenta como una
  llamada más cuando pasa por `tools/call`; `tools/list` solo se frena con el interruptor.

## Al actualizar una instalación que ya existe

La puerta queda **apagada en todos los espacios**, también en los que ya existían (sin fila, apagada) y no se
avisa a nadie: la persona lo ve al entrar a Ajustes → Agentes. Hoy no corta a nadie, porque ninguna pantalla
crea llaves todavía. La pantalla de llaves (tarea 13) tiene que decir que la puerta está apagada cuando lo
esté; si no, alguien crea su llave y el agente no entra sin que nadie le explique por qué.

## Lo que quedó fuera

- Un tope de filas o de bytes por día: el tope de llamadas y el de filas por llamada (ADR 0258) ya
  acotan lo que sale; medirlo por día pide una cuenta que se pueda probar y se deja para cuando se
  mida el uso real (tarea 15).
- Exportar la actividad y avisos cuando una autorización llega a su tope.
- Revocar desde esta pantalla: la pantalla de llaves es la tarea 13.

## La pantalla sigue el armazón de la app (28-dic-2026)

El equipo pidió que todo lo visual siga el sistema de diseño y se compare antes de armar. Se comparó la pestaña
con su estructura (página de actividad: encabezado, filtros en fichas, filas con estado) y con los
ADR 0222, 0240, 0241 y 0243. La pantalla usa `FormPanel` para el interruptor y los límites, `Panel`
para las llamadas frenadas y la actividad, `StatusChip` para el estado de la puerta y el resultado
de cada llamada, y `ChoiceMenu` (dos botones con menú, en la dirección) en lugar de dos selectores
sueltos. Solo cambia la forma: los datos, los permisos y los textos de la actividad no cambian.
