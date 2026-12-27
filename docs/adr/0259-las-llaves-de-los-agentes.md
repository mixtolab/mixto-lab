# 0259. Las llaves de los agentes: crear, vencer y revocar

Fecha: 27-dic-2026. Estado: vigente. Tarea 2 de F2b. Toca la ruta sensible
`apps/web/src/server/auth/` (`agent-grants.ts`, nuevo) y suma la migración 0046. Lo marcado como
propuesta no lo pedía el plan.

## Contexto

Un agente de afuera actúa por una persona, en un espacio. El plan pide que esa autorización herede
los permisos de la persona sin ampliarlos, que tenga ámbito y vencimiento, que la llave se muestre
una sola vez y que una llave revocada o vencida se rechace en la llamada siguiente. Sin plazo de
gracia: la siguiente.

## Decisión

**1. Una tabla, `agent_grant`.** Una fila es una autorización: persona, espacio, nombre, ámbito,
huella de la llave, vencimiento, último uso y revocación. El plan nombraba `access_token` para las
llaves y `oauth_grant` para las aprobaciones de la tarea 4. Va una sola: revocar todo, leer quién
llama y anotar una llamada tienen que valer para las dos, y con dos tablas cada una de esas cosas
habría que recordarla dos veces.

**2. En cada llamada se lee de nuevo.** `readAgentCaller` busca la huella, el miembro y el espacio
en una sola instrucción y no guarda nada para la siguiente. Es el `caller()` de `runTool` (ADR 0258).
De ahí sale todo lo que corta:

| Qué pasó                                    | La llamada siguiente |
| ------------------------------------------- | -------------------- |
| La llave se revocó o venció                 | `unauthenticated`    |
| Quitaron a la persona del espacio           | `unauthenticated`    |
| Se borró el espacio                         | `unauthenticated`    |
| La persona perdió el permiso que hace falta | `forbidden`          |
| La herramienta pide más que el ámbito       | `forbidden`          |

Los permisos no se copian en la llave: son los que la persona tiene en ese momento. Si se los
amplían, la llave los hereda, hasta donde llega su ámbito.

**3. La fila cuelga de la de miembro.** Quitar a alguien del espacio borra sus llaves, y si vuelve a
entrar no reviven. Lo hace la base, así que vale para cualquier camino que quite a un miembro.

**4. La llave** es `mixto_key_` más 32 bytes al azar. El comienzo fijo deja que un buscador de secretos
la reconozca si alguien la sube a un repositorio, y que el registro de la app la tape por su forma
en cualquier texto o campo (`scrub`). En la base queda su SHA-256 y sus últimas cuatro
letras, para reconocerla en la lista. No lleva scrypt como una contraseña: con 256 bits al azar no
hay nada que adivinar, y se calcula en cada llamada. Todo lo que no vale recibe el mismo error: quien
prueba llaves no se entera de cuál existió.

**5. Siempre vence.** 90 días si no se dice (el valor del plan) y un año a lo más. La hora la pone y
la compara la base.

**6. Crear pide haberse identificado hace poco** (ADR 0117), con la misma compuerta que ver las
sesiones. Una llave vive más que la sesión: sin esto, una cookie copiada se convierte en un acceso de
meses. Pide además `agent.use`. Nadie crea una llave para otra persona.

**7. Revocar no lo pide.** Cortar un acceso tiene que ser rápido, y lo cortado se vuelve a crear.
Revoca la dueña, aunque ya no pueda usar el agente, y quien tiene `agent.configure`, que también puede
revocar todas las del espacio de una vez. Puede revocar también las de un propietario, aunque el ADR
0006 no deje actuar sobre quien tiene más permisos: revocar solo quita acceso, y la dueña crea otra.
A los demás se les responde que la llave no existe.

**8. Dos cosas a la vez.** Crear toma la fila de miembro de esa persona, y revocar todas toma las del
espacio. Una llave a medio crear queda escrita antes, y se revoca con las demás, o espera y nace
después. Por el mismo candado, varias creaciones a la vez no pasan del tope. Revocar
todas las toma en el orden de su identificador: dos a la vez van en fila y no se traban.

**9. El último uso** se anota a lo más una vez por minuto. Sin eso, cada llamada escribiría. Si al
anotarlo la llave ya no está vigente, porque la revocaban en ese momento, la llamada se rechaza.

**10. Auditoría:** `agent_grant.created`, `agent_grant.revoked` y `agent_grant.all_revoked`, en la
misma transacción que el cambio. Llevan nombre, ámbito y vencimiento; nunca la llave, su huella ni
sus últimas letras. La de revocar todas dice cuáles eran y de quién, porque las filas se borran a los
30 días.

**11. Las llaves siguen vivas cuando la persona cambia o recupera su contraseña** (el equipo, 27-dic-2026).
Cambiarla cierra las sesiones, pero no corta los agentes. Si alguien supo la contraseña, pudo crear
una llave que dura hasta un año: hay que revisar la lista y revocar las que no se reconozcan. Lo hace
la persona o quien tiene `agent.configure`, y la pantalla para hacerlo llega con la tarea 13. Que un
administrador cierre las sesiones de alguien tampoco revoca sus llaves.

## Propuestas

- El tope de un año y el de 20 llaves vigentes por persona y espacio.
- Pedir la identificación reciente para crear.
- La limpieza de cada hora borra una llave 30 días después de vencida o revocada
  (`RETENTION.endedAgentGrantsMs`), igual que una invitación. Lo que pasó con ella queda en la
  auditoría.

## Lo que se supone

- Una llamada que ya pasó por `readAgentCaller` cuando se revoca termina: el corte es en la
  siguiente. Su plazo es el de la herramienta.
- **La llave vive más que una sesión.** `SESSION_MAX_AGE_HOURS` (720 horas si no se dice) obliga a
  volver a entrar; una llave dura 90 días y hasta un año. Con un proveedor de identidad, a quien le
  quitan el acceso allá deja de entrar cuando vence su sesión, pero sus llaves siguen mientras sea
  miembro del espacio. Lo que las corta es quitarlo del espacio.
- La limpieza cuenta los 30 días con la hora de la app, como con todo lo demás que borra. Si ese reloj
  se adelantara mucho, borraría llaves vigentes: quita acceso, nunca lo da.
- La base es una sola. Si algún día se lee de una copia, esta lectura va siempre a la principal: con
  una copia atrasada, una llave revocada seguiría valiendo un rato.

## Para las tareas que siguen

- **Tarea 3:**
  - `caller` es `() => readAgentCaller(db, llave)`, sin memoria entre llamadas. Listar las
    herramientas también lee quién llama.
  - La llave ya dice el espacio y la persona (`actor.workspaceId`, `actor.userId`). Si la dirección de
    la puerta nombra un espacio, se compara con ese y no se usa para elegir otro.
  - La llave viaja solo en `Authorization: Bearer`, nunca en la dirección ni en una cookie, y la
    sesión del navegador no sirve para entrar por la puerta. No se escribe en ningún registro.
  - `readAgentCaller` acepta un texto cualquiera o nada, y responde siempre el mismo
    `unauthenticated`: la puerta contesta 401 igual en todos los casos. Antes de buscarla limita
    los intentos con llaves que no valen, y los anota sin la llave.
  - No mira permisos. `runTool` pide `agent.use` en cada llamada; lo que la puerta conteste sin pasar
    por `runTool`, como la lista, lo tiene que pedir ella.
  - Todavía no hay pantalla para crear una llave. Las pruebas la crean con `createAgentKey` y una
    sesión con `identified_at` puesto, como `sessionOf` en `agent-grants.test.ts`.
- **Tarea 4:** la aprobación es una fila de esta tabla, con lo que haga falta agregarle. Los códigos y
  tokens que se renuevan van en las suyas, colgadas de esta: así revocar corta las dos vías. Tiene que
  soltar `secret_hash` y `secret_ending`, que hoy son obligatorias y una aprobación no tiene; sumar una
  segunda forma de leer quién llama, por el token de la aprobación; y decidir si las aprobaciones
  cuentan en el tope de 20.
- **Tarea 12:** la nota de una llamada apunta a la autorización con `on delete set null`, y guarda
  aparte persona, espacio y nombre: la limpieza borra la fila a los 30 días. El vencimiento por
  defecto y el máximo se vuelven ajustes del espacio.
- **Tarea 13:** las pantallas usan `listOwnAgentGrants` y `listWorkspaceAgentGrants`.
  `createAgentKey` falla con el motivo `identifyFirst` o `tooManyKeys`. El nombre puede traer letras
  invisibles o que cambian la dirección del texto, igual que el de una conexión: la lista lo aísla
  al mostrarlo. Al cambiar o recuperar la contraseña conviene avisar que las llaves siguen vivas y
  llevar a la lista (decisión 11).

## Descartado

- **Guardar en memoria quién es cada llave.** Ahorra una lectura por llamada y rompe la condición: en
  otra instancia, una llave revocada seguiría valiendo.
- **Una llave firmada con los datos adentro.** No se puede revocar sin preguntar a la base, y si se
  pregunta, la firma sobra.
