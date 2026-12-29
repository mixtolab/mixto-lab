# 0067. El turno del primer arranque

Fecha: 2026-11-20. Estado: aceptada, revisada (frontera F1-1). Arreglo (N3). Lo marcado como
propuesta no estaba pedido.

## Qué pasaba

`createFirstOwner` (`apps/web/src/server/setup.ts`) tomaba `pg_advisory_xact_lock(7216530915)` antes
de mirar si ya había usuarios, también con el arranque cerrado. Un candado de número suelto no es
de nadie: cualquier sesión de la misma base que repita el número lo toma, también la consulta de una
persona por el almacén (ADR 0033, ADR 0054). Mientras lo tenía, cada envío del formulario de
`/setup` esperaba, y cada espera ocupaba una conexión del pool de la app. Es el mismo defecto que otro
cambio cerró en las migraciones.

## Decisión

1. **El turno es un candado sobre una tabla sin datos, en un esquema que es solo de la app:**
   `lock table "mixto_turns"."first_owner_turn" in exclusive mode`, tomado dentro de la misma
   transacción que crea al primer usuario. La tabla nunca tiene filas; existe para que se la tome.
   Migración `0028_turno_primer_arranque` (esquema y tabla; sin permisos para nadie más).
   - **Por qué no la tabla `user`**, que era lo que decía el issue como ejemplo, y es lo primero que
     se probó: está en `public`, y cualquier rol que conecte a la base puede nombrarla. Medido con un
     rol sin ningún permiso: `prepare p as delete from "user"` (o `update`, o `select … for
     update`) toma `row exclusive` (o `row share`) sobre la tabla al analizar la sentencia, antes de
     revisar el permiso, y la tiene hasta que acaba su transacción. `exclusive` espera a ese rol. El
     almacén de materialización no deja pasar `prepare` (solo lecturas, ADR 0033), pero otra sesión
     con otro rol sí podría, y el defecto seguiría: alguien ajeno hace esperar al
     formulario. Hay prueba de esto (ver "Cómo se prueba").
   - **Por qué un esquema propio.** Igual que el diario de las migraciones (ADR 0054): un rol sin
     uso del esquema no puede nombrar la tabla, así que `lock table` en cualquier modo, `prepare`
     de una escritura o de un `for update`, y `comment` fallan por permiso (42501) _antes_ de tomar
     nada. Un esquema nuevo no da permisos a nadie de fábrica. La comprobación del almacén
     (`isolation.ts`) mira los permisos de su rol sobre tablas fuera de su esquema, no existencia:
     un esquema sin permisos no la afecta (la suite del almacén sigue verde).
   - Por su número interno sí se alcanzan funciones como `pg_relation_size(oid)`, que toman un
     candado liviano (`access share`) mientras corren y lo sueltan; `exclusive` no choca con él. Hay
     prueba de que no deja nada.
   - **Qué bloquea, mientras dura la transacción:** solo a otro primer arranque. Ninguna otra
     escritura de la app toca esa tabla. Las lecturas de `user` (la página de `/setup`, el inicio de
     sesión, la mirada de abajo) siguen andando.
   - **Qué escrituras sobre `user` no espera, y por qué no importa.** El turno no es de `user`, así
     que no frena a nadie que escriba ahí. Mientras el arranque está abierto no hay usuarios, y las
     únicas formas de crear uno son `/setup` (este turno) y aceptar una invitación, que exige una
     invitación, que exige un espacio y su propietario: no existe antes del primer arranque. El
     registro abierto está apagado (`disableSignUp`, `auth.ts`).
2. **Antes de tomar nada, se mira si el arranque ya está cerrado.** `hasAnyUser(db)` corre como una
   lectura suelta, fuera de la transacción. Con un usuario, lanza `not_found` (motivo
   `setupClosed`) sin abrir transacción ni tomar un candado más que la lectura de esa sentencia.
   Es lo normal: el arranque se cierra una vez y se queda cerrado.
3. **Dentro del turno se vuelve a mirar.** Dos envíos a la vez pasan la mirada del punto 2 (la base
   está vacía para los dos). El primero toma el turno y crea; el segundo espera en `lock table`, y
   cuando el primero confirma, su segunda lectura (cada sentencia ve lo ya confirmado, en
   `read committed`) ve al usuario y responde "cerrado". Queda un solo primer usuario. Sin el
   turno, dos envíos con correos distintos crearían dos propietarios: nada en la base lo impide, y
   el correo único solo frena el mismo correo.
4. **La espera por el turno no tiene plazo propio.** Quien lo tiene es otro envío del mismo
   formulario (una transacción que dura lo que tarda en calcular la contraseña) o quien opera la
   base. Poner un `lock_timeout` convertiría una espera legítima en un error al azar; con la
   transacción cortada, la base suelta el turno sola. Valen los plazos que ya tenga la base.
5. **`createFirstOwner` recibe un `DatabaseExecutor`** y no un `Database` (propuesta, para la
   prueba): lo único que usa es `transaction`, y así la prueba puede darle una transacción abierta
   y mirar en `pg_locks` lo que tomó.
6. **Ningún candado suelto de número fijo en el producto.** `scripts/check-advisory-locks.mjs`
   recorre el código y el SQL de `apps/`, `packages/` y `deploy/`, quita los comentarios (un
   comentario que explica por qué no se usa uno no es un uso; también sabe que una expresión
   regular como `/\/*$/` no abre un comentario) y falla si encuentra `pg_advisory_*`. Lo corre su
   prueba (`scripts/check-advisory-locks.test.mjs`) sobre el repo entero, dentro de
   `node --test scripts/*.test.mjs`, que ya corre en `pnpm test` y en el CI: no toca `ci.yml`.
   También se puede correr aparte: `pnpm check:locks`.
   - No mira las pruebas: sus compuertas y sus casos de contención las arma cada prueba.
   - Una sola excepción, escrita en el guion con su razón: `packages/db/src/test-database-cleanup.ts`,
     apoyo de las pruebas que toma una llave sacada del nombre de una base de prueba (ADR 0053).
     Ahí el guion exige que la llave llegue como parámetro (`$1`): un número escrito falla.
   - Es una búsqueda en el texto, no un análisis: no ve un `pg_advisory` armado juntando pedazos de
     texto. Quien lo arme así lo hace a propósito, y la revisión lo ve.

## Lo que se supone

- **La app usa para migrar y para correr la misma cuenta de la base** (`DATABASE_URL`, como dicen
  `docs/installation.md` y el compose): es dueña de la tabla del turno. Si una instalación corre con
  otra cuenta sin permisos sobre ese esquema, el primer arranque falla con 42501 y el formulario
  muestra su error genérico: no se crea nada ni se pierde nada.
- **Nadie con permisos sobre el esquema toma la tabla por fuera.** Si lo hace (un superusuario,
  quien opera la base), el primer arranque espera hasta que suelte. Es quien opera.
- **Mientras el arranque está abierto, ninguna otra ruta crea usuarios.** Si un día se suma otra
  forma de crear usuarios sin invitación, esa forma tiene que tomar el mismo turno.
- **No corren a la vez la versión anterior (número fijo) y esta (tabla).** Los dos turnos no se
  excluyen entre sí, y no se vuelve a tomar el número: eso reabriría otro cambio (igual que en el ADR
  0054). Si en una base sin usuarios un envío llega a cada versión a la vez, los dos ven la base
  vacía y quedan dos propietarios, cada uno con su espacio (medido en la prueba "supuesto"; el
  espacio y el correo distintos lo permiten). No se pierde ni se mezcla nada: quien opera deja una
  de las dos cuentas. Lo evita lo que ya manda para actualizar: detener antes toda instancia con
  el código anterior (ADR 0064, "Actualizar exige detener antes las instancias anteriores"), y
  aquí solo cuenta una instalación nueva, sin usuarios, que se actualiza justo mientras alguien
  llena `/setup`.
- **Quien tiene el turno está vivo y avanza, o murió.** Si el proceso queda detenido sin morir
  (como en "Lo que queda" del ADR 0054 y otro cambio), los demás envíos esperan hasta que quien opera
  corte esa conexión. Va en "Queda abierto" del PR.
- **Si algo de esto falla**, lo peor es una espera o un error del formulario. Nunca dos primeros
  usuarios mientras el turno se respete.

## Lo que cuesta

- Una migración, un esquema y una tabla sin filas más.
- Un primer arranque en curso hace esperar a los demás envíos de ese formulario. Dura lo que tarda
  en calcular una contraseña.
- La prueba que mira `pg_locks` dentro de una transacción abierta (en vez de después) existe
  porque un error deshace lo que se tomó: mirar después no vería nada.

## Cómo se prueba

`apps/web/src/server/setup.test.ts`, con conexiones de verdad al Postgres de prueba:

- Con otra sesión que tiene tomado `pg_advisory_lock(7216530915)` y `pg_advisory_xact_lock(7216530915)`,
  el envío crea al primer usuario sin esperar; con el arranque ya cerrado responde "cerrado".
- Dos envíos a la vez, cada uno con su conexión: el primero queda dentro con el turno tomado, la
  prueba espera a que `pg_locks` muestre al segundo esperando el turno (no un plazo) y entonces
  suelta al primero. Uno crea, el otro responde "cerrado", y queda un usuario, un espacio y una
  membresía. Se conserva además la prueba anterior de dos envíos con `Promise.allSettled`.
- Con el arranque cerrado, el envío no abre transacción y, en `pg_locks`, no tiene nada más que el
  `access share` de la lectura.
- Con el arranque abierto, lo que toma es `exclusive` sobre la tabla del turno y ningún `advisory`.
- Un rol sin permisos no puede tomar el turno en cuatro modos, ni con `prepare` de una escritura o
  de un `for update`, ni con `comment`: todo da 42501; por su número interno llega al tamaño y no
  deja nada tomado.
- Un rol sin permisos que deja tomadas `user` y `workspace` con `prepare` (medido: las toma) no
  hace esperar al formulario. Con el turno sobre `user`, esta prueba falla.
- El supuesto de arriba, medido: una versión anterior y esta a la vez dejan dos propietarios.
- Con el `setup.ts` anterior (medido sobre el archivo final) fallan cinco de las once: las que miden
  el turno nuevo y la del supuesto.

`scripts/check-advisory-locks.test.mjs`: el repo no tiene ninguno; un comentario no cuenta; un uso
en una cadena, una plantilla o SQL sí, con su línea; una expresión regular con `/*` adentro no se
traga el resto; el archivo de apoyo pasa con llave por parámetro y falla con un número.

## Para las tareas que siguen

- Quien agregue otra forma de crear usuarios sin invitación toma antes
  `lock table "mixto_turns"."first_owner_turn" in exclusive mode` y vuelve a mirar si ya hay
  usuarios.
- Quien necesite un turno nuevo lo pone sobre una tabla de `mixto_turns` (migración nueva), nunca
  sobre un número ni sobre una tabla de `public`: `pnpm check:locks` falla si aparece un
  `pg_advisory_*`. Si de verdad hace falta uno en el apoyo de las pruebas, va a `PERMITIDOS` con su
  razón, y su llave sale de un parámetro.
