# 0006. Permisos: roles como listas y una sola pregunta

Fecha: 2026-11-17. Estado: aprobada por el equipo el 2026-11-17, con las cuatro propuestas (contrato
de una sola vez).

## Decisión

Todo acceso se decide con una sola pregunta, `can(actor, permiso, recurso)`, que vive en
`@mixto/core` (`permissions.ts`). La usan igual las rutas, la interfaz, las tareas programadas y
el agente. No lee la base: recibe los hechos y responde sí o no.

- **Permiso.** Una clave del catálogo `PERMISSIONS`, con la forma `objeto.verbo`. Cada permiso
  declara sobre qué tipo de recurso se pregunta. F0 trae once, uno por fila de la matriz.
- **Rol.** Una clave más una lista de permisos sueltos. En `member.role` se guarda solo la clave.
  Los cuatro de fábrica (`owner`, `admin`, `editor`, `viewer`) son listas escritas completas, no
  una escalera, y no se editan.
- **Actor.** Una persona dentro de un espacio, con los permisos de su rol. Se arma con
  `actorFromMember` (o `findActor` en `@mixto/db`, que lo lee de la base en cada petición).
  Quien no es miembro no tiene actor.
- **Recurso.** El espacio completo, o un objeto dentro de un espacio (página, consulta,
  conexión). Lleva el espacio del objeto guardado, nunca el que dice la petición.

## Matriz de F0

| Acción                                        | Permiso               | Propietario | Administrador | Editor | Lector |
| --------------------------------------------- | --------------------- | ----------- | ------------- | ------ | ------ |
| Ver páginas publicadas a las que tiene acceso | `page.view`           | Sí          | Sí            | Sí     | Sí     |
| Usar el agente                                | `agent.use`           | Sí          | Sí            | Sí     | Sí     |
| Crear y editar páginas                        | `page.edit`           | Sí          | Sí            | Sí     | No     |
| Crear y editar consultas guardadas            | `query.edit`          | Sí          | Sí            | Sí     | No     |
| Crear y editar conexiones                     | `connection.manage`   | Sí          | Sí            | No     | No     |
| Editar tema y navegación                      | `appearance.edit`     | Sí          | Sí            | No     | No     |
| Configurar el agente                          | `agent.configure`     | Sí          | Sí            | No     | No     |
| Invitar, cambiar roles y quitar miembros      | `member.manage`       | Sí          | Sí            | No     | No     |
| Ver auditoría y uso                           | `audit.view`          | Sí          | Sí            | No     | No     |
| Cambiar ajustes del espacio de trabajo        | `workspace.configure` | Sí          | Sí            | No     | No     |
| Transferir la propiedad o borrar el espacio   | `workspace.own`       | Sí          | No            | No     | No     |

Las 44 celdas tienen su prueba en `permissions.matrix.test.ts`. La matriz de la prueba está
escrita a mano, aparte de las listas del código: cambiar un rol sin cambiar la matriz falla.

## Reglas que no cambian

1. **Cerrado por defecto.** Rol desconocido, permiso desconocido, recurso de otro tipo, recurso
   sin espacio o actor incompleto: la respuesta es no.
2. **Nunca entre espacios.** Un actor solo puede algo sobre recursos de su propio espacio.
3. **Se pregunta con `can`, no por el rol.** Ningún código compara `role` ni lee la lista de
   permisos del actor. Así el alcance de un permiso puede afinarse después sin tocar a quien
   pregunta.
4. **No hay actor del sistema.** Una tarea programada o el agente preguntan con el actor de una
   persona (su dueño, o quien pregunta).
5. **Nadie da un permiso que no tiene.** El rol que se entrega no puede traer más que el de
   quien lo entrega. Por eso solo un propietario nombra a otro propietario.
6. **Siempre queda un propietario.** Quitar o degradar al último se rechaza.

Las reglas 5 y 6 están en `decideMemberChange`, que decide invitar, cambiar un rol y quitar a
alguien. `assignableRoles` entrega los roles que una persona puede dar, para el selector.

La regla 1 vale también para los datos de un cambio de miembros: si no viene la persona sobre
la que se actúa, o su rol de hoy, el cambio se niega (`unknown_change`). El catálogo de permisos
y los roles de fábrica quedan fijos al correr: ningún código les suma ni les cambia nada.

## Propuestas (no estaban pedidas, aprobadas)

- **Nadie cambia ni quita a quien tiene más permisos que él.** Un administrador no puede quitar
  ni degradar a un propietario. Sin esto, con dos propietarios un administrador podría sacar a
  uno.
- **La base también cuida al último propietario** (migración `0004`). Rechaza quitar o degradar
  al último, también si se borra a la persona, y pone en fila dos cambios simultáneos. Borrar el
  espacio completo sí se permite. Sigue la línea del ADR 0004: lo que importa lo hace cumplir la
  base además del código. Vale con cualquier nivel de aislamiento: con `REPEATABLE READ` o
  `SERIALIZABLE`, el segundo de dos cambios simultáneos falla con un error de serialización en
  vez de pasar, y quien lo pidió puede repetirlo.
- **Un espacio puede tener varios propietarios.** Transferir la propiedad es nombrar a otro
  propietario y, si se quiere, bajar de rol después.
- **Un rol a medida nunca trae más que el administrador**, aunque esté mal guardado: lo que sobre
  se descarta al leerlo, igual que un permiso que la versión instalada no conoce.

## Cómo crece sin romperse

- **Permiso nuevo** (F1 en adelante): se agrega al catálogo y a los roles de fábrica que lo
  traen, y se suma su fila a la matriz. Las pruebas exigen que la matriz cubra todo el catálogo.
- **Acceso por página, por persona y grupo** (F3): el dato de quién entra se agrega al recurso
  página como obligatorio, para que el compilador obligue a cada llamada a entregarlo, y el
  actor suma sus grupos. La firma de `can` no cambia.
- **Roles a medida y permisos acotados a carpetas o páginas** (F4): los roles guardados se
  pasan a `actorFromMember`. Desde que existan roles guardados, una clave de permiso no se
  renombra ni se reutiliza; hasta entonces se pueden dividir (por ejemplo, separar invitar de
  quitar).
- **Enlaces y llaves** (F6b): son otras formas de actor, armadas en el mismo lugar.
- **Filas y columnas** (F4): no pasan por `can`. Las aplica el motor de consultas.
- **Acciones de la instalación** (crear espacios, F6): quedan fuera de este contrato, que es por
  espacio. Se decide al llegar.

## Para las tareas que siguen

- Tarea 9: usar `findActor`, `decideMemberChange` y `countOwners`. Al transferir la propiedad,
  primero se nombra al nuevo propietario y después baja el anterior. Una invitación guarda el
  rol que se comprobó al crearla; si quien invitó pierde el permiso antes de que se acepte,
  conviene anularla o volver a comprobar al aceptar.
- Rutas: `assertCan` lanza `forbidden` con el motivo en `details.reason`.
- Interfaz: el actor es un objeto plano y se puede pasar del servidor al navegador para mostrar
  u ocultar secciones con `can`. El servidor siempre vuelve a preguntar.
