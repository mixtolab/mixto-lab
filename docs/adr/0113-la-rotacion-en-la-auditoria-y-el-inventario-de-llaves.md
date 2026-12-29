# 0113. La rotación queda en la auditoría, y un inventario de llaves

Fecha: 2026-11-22. Estado: aceptada, revisada. Arreglo (N3, F1-5), requisito SC-05
de la lista de control y línea S14 del plan. Toca una ruta sensible
(`packages/platform/src/secrets/`) y lleva su revisión propia. Sin migración y sin dependencias
nuevas. Cambia `packages/core/src/config.ts`: la marca de los secretos, sin cambiar cómo se lee
nada. Lo marcado como propuesta no estaba pedido.

## Qué pasaba

La rotación de `MASTER_KEY` y el recifrado por lotes (ADR 0014 y 0024) funcionaban, pero:

1. El recifrado dejaba `secrets.resealed` en el registro técnico y nada en `audit_log`: quien audita
   no veía cuándo se rotó la llave ni si terminó.
2. No había un documento con cada llave y secreto de la instalación, su algoritmo, dónde vive y cómo
   se rota.

Además, el lote de `resealConnectionSecrets` no era una unidad: leía los secretos, volvía a sellar
cada uno con su propia sentencia y contaba al final. Un corte a la mitad dejaba la mitad cambiada y
ninguna constancia de ella.

## Decisión

### La fila de auditoría

1. **Una fila `secrets.resealed` por espacio y por lote** en que a ese espacio se le volvió a sellar
   algo. Sin autor (`actor_id` vacío: lo hizo la tarea), con su hora puesta por la base como toda fila de
   auditoría. El detalle (`after`) lleva:
   `origin` (`tick`: la llamada al punto de entrada de tareas que autoriza `TICK_SECRET`, o `direct`),
   `resealed` (cuántos secretos de ese espacio quedaron con la llave de hoy en este lote), `failed`
   (cuántos no abrieron), `remaining` (cuántos de ese espacio siguen con otra llave después del lote),
   `complete` (`remaining` es cero), `fromKeyIds` (de qué llaves) y `toKeyId` (hacia cuál).
2. **Es por espacio porque `audit_log.workspace_id` es obligatorio** y cada secreto es de un espacio.
   Un espacio ve en su propia pantalla de auditoría cuándo y cuántos de sus secretos se rotaron.
   Hacerlo por instalación pedía hacer nula esa columna, una migración que cambia la tabla de la que
   depende toda la auditoría: no cabía en este arreglo (ver "Queda abierto").
3. **Lo que la fila nunca lleva:** el valor de ninguna llave, ni un trozo; ningún secreto en claro; ningún
   texto sellado. Lleva el **identificador** de las llaves (`k1`, `k2`), que no es parte de la llave:
   es la etiqueta que el operador eligió, y ya viaja en cada texto sellado y en las tablas
   (`connection_secret.key_id`). Sin ese identificador la fila no diría de qué llave a cuál se rotó.
   _(Es una suposición: que el identificador no es secreto. Si alguien lo eligiera derivado de la
   llave, estaría rompiendo la regla de `docs/seguridad/inventario-de-llaves.md`, que lo pide
   arbitrario (pasos de [Rotating the master key](../seguridad/inventario-de-llaves.md#rotating-the-master-key)). La prueba busca todo trozo de 12 caracteres de las llaves, en base64, base64url y hex.)_
4. **Una pasada que no cambió nada no deja fila.** Quien no pudo abrir un secreto lo reintenta en
   cada llamada; una fila por intento llenaría la auditoría de lo mismo. El fallo se ve en la fila
   del lote que sí avanzó (`failed`, `remaining`, `complete: false`) y sigue en el registro técnico
   (`secrets.reseal_failed`).

### Que la fila no mienta

5. **La fila va en la misma transacción que el lote que la justifica.** `resealConnectionSecrets`
   abre una transacción, vuelve a sellar y cambia los secretos del lote, cuenta lo que queda por
   espacio y escribe las filas, todo antes de confirmar. Si el lote se corta (un error que no es de la
   caja, una conexión que se cae, un reinicio), la transacción se deshace: no queda ni un secreto
   cambiado ni una fila. Si la fila no se puede escribir, tampoco se cambia nada, y la siguiente
   llamada lo reintenta. **Lo que pasa si algo falla nunca es perder un secreto:** un secreto que no
   se rotó sigue con su llave anterior, que sigue abriéndolo, y la auditoría no afirma que terminó.
6. **`complete` se mide dentro de la transacción, con el turno tomado.** `remaining` se cuenta por
   espacio después de los cambios del lote. Con un solo lote a la vez, lo que dice la última fila de
   un espacio es lo que había al confirmarse el último cambio en él.
7. **Un lote a la vez, con un turno que no espera.** El lote toma la fila `secrets.reseal_turn` de
   `app_setting` con `select … for update skip locked`. Si otra instancia la tiene, esta no espera ni
   cuelga: dice `busy` y lo hace la siguiente llamada del programador. Sin el turno, dos instancias a la vez podían dejar en sus filas un `remaining` mayor que
   cero que ya no era cierto: cada una veía sin confirmar lo que la otra cambió. **No se usa un
   candado suelto de la base** (`pg_advisory_*`, ADR 0067: cualquier sesión de la misma base puede
   tomarlo y lo vigila `pnpm check:locks`). Un candado de fila no lo puede tomar quien no puede
   escribir esa tabla, y `skip locked` hace que, aun si alguien lo tomara, lo único que pase es que se
   salte una pasada. La fila del turno se crea fuera de la transacción del lote
   (`insert … on conflict do nothing`), así dos instancias que la crean a la vez no se esperan más
   que una sentencia. La transacción del lote lleva su propio plazo de sesión ociosa, para que una
   instancia detenida a la mitad no deje tomados el turno y los secretos (revisión, punto 2).

8. **La hora de la fila y el turno.** La lista de auditoría ordena por la hora de la fila, que es la del
   inicio de su transacción (ADR 0077), y no la de cuando se confirmó. Una instancia que empezó su
   transacción antes pero tomó el turno después de que otra confirmara dejaría una fila con hora más
   vieja y datos más nuevos: "la fila más reciente" de un espacio podría decir que quedó a medias
   cuando ya terminó. Por eso la fila del turno guarda la hora de base del último lote que dejó
   filas (`lastBatchAt`, escrita con `now()` en la misma transacción), y un lote cuya transacción
   empezó antes o a la misma hora sale como `busy` sin escribir. _(Suposición: el reloj de la base
   no retrocede. Si lo hiciera, los lotes se saltan hasta que lo pase; nunca se pierde ni se pisa un
   secreto, y la siguiente llamada lo reintenta.)_

### El inventario

9. **`docs/seguridad/inventario-de-llaves.md`**, con dos secciones sobre la configuración y una de
   lo derivado:
   - [Configuration secrets](../seguridad/inventario-de-llaves.md#configuration-secrets): cada variable secreta con su algoritmo, dónde vive y cómo se
     rota (`MASTER_KEY`, `MASTER_KEY_READ_ONLY`, `AUTH_SECRET`, `TICK_SECRET`, `OIDC_CLIENT_SECRET`,
     `SMTP_PASSWORD`, `S3_SECRET_ACCESS_KEY`, y `DATABASE_URL` y `REDIS_URL`, que llevan la contraseña
     de la base y de Redis dentro).
   - [Configuration variables that are not secret](../seguridad/inventario-de-llaves.md#configuration-variables-that-are-not-secret): todas las demás, por nombre.
   - [Derived keys and stored secrets](../seguridad/inventario-de-llaves.md#derived-keys-and-stored-secrets): lo que no es una variable pero es una llave o un secreto
     (la llave de uso de `MASTER_KEY`, los secretos de las conexiones, la comprobación de la llave, la
     del flujo de entrada, las claves de los roles del almacén, las contraseñas de las personas).
   - El paso a paso de la rotación de `MASTER_KEY`, con cuándo retirar la llave vieja leyendo la
     auditoría.
10. **`config.ts` declara qué es secreto, en un solo lugar.** Toda variable secreta se marca en el
    esquema con `markSecret` (o con `secret(…)` y `optionalSecret`, que la llevan puesta): es una
    marca de zod (`.meta({ secret: true })`) y `SECRET_VARIABLES`, que se exporta, sale de leerla en
    cada variable del esquema. Se marcan las siete llaves y contraseñas (`MASTER_KEY`,
    `MASTER_KEY_READ_ONLY`, `AUTH_SECRET`, `TICK_SECRET`, `OIDC_CLIENT_SECRET`, `SMTP_PASSWORD` y
    `S3_SECRET_ACCESS_KEY`) y las dos direcciones que llevan una clave dentro (`DATABASE_URL` y
    `REDIS_URL`), que el nombre no delata.
    **Qué más cambia en ejecución: nada.** La marca no cambia cómo se lee ni cómo se valida la
    variable (los 47 casos de `config.test.ts` pasan sin tocarlos). `loadConfig` sigue diciendo solo el
    nombre de la variable y el mensaje del problema, nunca su valor, así que la marca no cambia lo que
    sale en errores ni registros. La marca sobrevive a `.refine` y a `configSchema.pick` (lo usa
    `apps/web/src/ops/reset-link.ts`). Zod no la conserva al encadenar `.transform`, `.optional`,
    `.default` ni `.partial()`; `SECRET_VARIABLES` la busca también dentro de lo que el esquema
    envuelve, así que da lo mismo dónde se ponga (corregido en la revisión, punto 4: decía que
    sobrevivía a `.transform`). Nada más lee `configSchema.shape` fuera de pruebas.
11. **La prueba** (`packages/core/src/config-secrets.test.ts`) **no usa una lista copiada a mano.** Las
    variables salen del esquema de `config.ts` (`configSchema.shape`) y de su texto (cualquier
    `env.NOMBRE` y cualquier nombre en mayúsculas entre comillas, para no perder una que se lea fuera
    del esquema). Cuáles son secretas lo dice `SECRET_VARIABLES`, y solo eso. El nombre (`SECRET`,
    `PASSWORD`, `PASSPHRASE`, `TOKEN`, `CREDENTIAL`, o `KEY` como última palabra) es una segunda red.
    Falla si:
    - una variable declarada secreta, o que se llama como una, no está en la sección de secretos, o
      está en las dos;
    - una variable que se llama como un secreto no está declarada en `config.ts`;
    - el inventario trata como secreto una variable que `config.ts` no declara (el caso de una
      dirección con clave a la que se le quita la marca);
    - una variable que la configuración lee no está en ninguna de las dos secciones (también una no
      secreta: obliga a decidir);
    - un secreto no tiene su algoritmo, su lugar y su rotación;
    - el inventario nombra una variable que la configuración ya no lee.
12. **Cada falla del inventario está armada a propósito en la misma prueba**, con entradas
    inventadas (una variable secreta nueva, una declarada secreta aunque su nombre no lo diga, una
    dirección con clave sin marca, un secreto en la sección equivocada, una fila incompleta, un
    nombre que ya no existe), para que la regla misma tenga su prueba y no solo su resultado de hoy.
    Y se probó sobre la configuración real quitando la marca de `REDIS_URL` y de `DATABASE_URL`, y
    agregando una variable nueva con nombre de secreto, otra marcada y otra no secreta, sin nombrarlas:
    cada una dio rojo.

## Cómo se sabe hoy que el recifrado de la instalación terminó

Ninguna fila de auditoría lo dice por toda la instalación: cada una describe solo el lote que la
escribió, en la misma transacción, y solo habla de un espacio. Lo que hoy se puede comprobar:

1. **En la base:** `select key_id, count(*) from connection_secret group by key_id`. Terminó cuando
   la única llave que aparece es la de hoy (`MASTER_KEY`). Es la comprobación que no depende de la
   auditoría ni del registro, y **la única que sirve para decidir que la llave vieja se puede
   retirar**, junto con que no queden consultas en cola selladas con ella
   (`select count(*) from query_job where split_part(request, '.', 2) = '<llave vieja>'`). El
   inventario la da en el paso 5 (revisión, punto 3).
2. **En la auditoría de cada espacio con secretos:** la fila `secrets.resealed` más reciente dice
   `complete: true`. Es la constancia, no la señal: un espacio sin fila puede no haber tenido nada
   que rotar, pero también puede ser que el lote todavía no le llegó o que sus pendientes solo
   fallan (corregido en la revisión: decía que sin fila no había nada con otra llave).
3. **La comprobación de la llave** (`secrets.key_check`, que lee `/api/health`) se vuelve a sellar sola
   con la llave de hoy en la primera llamada de tareas tras rotar. Dice que la llave de hoy abre la
   instalación, no que terminó el recifrado de las conexiones: no sirve como señal de término.

## Cómo se prueba

- `reseal.test.ts` (platform, contra una base real): la fila por espacio con sus campos, que ninguna
  fila lleva un trozo de una llave ni un secreto ni un sellado, el lote a medias y el que termina
  (`complete` falso y verdadero), la llave que ya no está, un fallo con avance, la pasada sin
  avance (sin fila), el lote cortado a la mitad (sin cambios y sin fila), la fila que no se puede
  escribir (sin cambios), dos instancias a la vez, el turno tomado por otra (no espera, no cambia),
  la hora del último lote en el turno (y que un lote que empezó antes no escribe: se prueba con una
  hora futura, sin plazos), y la llamada del punto de entrada de tareas (`origin: tick`).
- `config-secrets.test.ts` (core): el inventario contra la configuración real y cada falla armada.
- Ninguna depende de cuánto tarda la máquina (ADR 0042): el turno ocupado se arma con una
  transacción que lo toma y espera una señal, no un plazo.

## Lo que cuesta

- Si el lote es de 200 secretos, la transacción dura lo que tarden 200 sellados (milisegundos) y
  mantiene bloqueadas las filas que cambia. Un cambio del mismo secreto que llegue en ese rato espera
  a que termine y, al reevaluar, no se pisa.
- Un espacio cuyos secretos ya estaban con la llave de hoy no tiene fila. Tampoco la tiene uno al
  que el lote todavía no le llegó, ni uno cuyos pendientes solo fallan: "sin fila" no dice si quedó
  algo por rotar (corregido en la revisión: decía que quería decir "nada que rotar"). Eso se mira en
  la base.
- La auditoría registra el recifrado, no el momento en que alguien cambió `MASTER_KEY` en el
  entorno: la app no ve ese cambio. Lo más cercano es la primera fila, con su `fromKeyIds` y
  `toKeyId`.
- Una variable secreta que se agrega sin marcar y cuyo nombre no lo dice (una dirección con clave
  dentro, por ejemplo) pasa la prueba si quien la agrega la pone en la sección de las que no son
  secretas. Lo que sí hace la prueba es obligar a decidir, nombrarla, y a que lo que el inventario
  llama secreto esté marcado en `config.ts`. La revisión del PR mira esa decisión.

## Para las tareas que siguen

- **Agregar una variable a `config.ts`** exige nombrarla en el inventario, en la sección que
  corresponda. Si es un secreto (también una dirección con una clave dentro), se marca con
  `markSecret` y va en la sección de secretos con su algoritmo, dónde vive y cómo se rota: la prueba
  da rojo si no.
- **Agregar otro lugar donde se guarde algo sellado con `MASTER_KEY`** exige decidir si entra a la
  pasada de recifrado y a la fila de auditoría, y sumarlo a la sección [Derived keys and stored secrets](../seguridad/inventario-de-llaves.md#derived-keys-and-stored-secrets)
  del inventario y al paso 5 de la rotación. Hoy son tres (corregido en la revisión: decía
  que solo `connection_secret`): `connection_secret`, que la pasada vuelve a sellar; la comprobación
  de la llave en `app_setting`, que se vuelve a sellar sola; y la petición de una consulta en cola
  (`query_job.request`, `apps/web/src/server/query-jobs.ts`), que no se vuelve a sellar y se borra al
  terminar la consulta.
- **El plazo de sesión ociosa del lote** (`RESEAL_IDLE_TIMEOUT_MS`, 30 segundos) es de la transacción
  del lote y de nadie más. Cuando el pool de la app tenga el suyo para toda transacción, este
  se puede quitar.
- **Una acción de auditoría nueva** va en `AUDIT_ACTIONS` y en los dos idiomas (`secrets.resealed`
  ya está). Los campos del detalle no pueden llamarse como un secreto: el ocultador de `redact`
  tapa los que sí (`key`, `secret`, `token`…, por eso `fromKeyIds` y `toKeyId` y no `keys`).
- **La pantalla de salud** que `reseal.ts` ya anuncia puede leer `remaining` y la última fila
  `secrets.resealed` de cada espacio.

## Queda abierto

- **Una fila de la auditoría por instalación**, para ver "terminó" de un vistazo sin recorrer los
  espacios. Pide una migración que haga opcional `audit_log.workspace_id` o una tabla aparte.

## Cambios de la revisión

Revisó: Fable 5.2, esfuerzo alto, el 22-nov-2026 (PR de revisión sobre `claude/arreglo-159`). Cuatro
graves, cada uno arreglado con una prueba que falla sin el arreglo. Los menores van en el informe de
la revisión, para un issue.

1. **El turno valía para cualquier fila de `app_setting` que guardara una hora (de mantenimiento).**
   La condición del turno se armaba con `and(clave = turno, hora is null or hora < now())`, y
   `and` no pone paréntesis: quedaba `(clave = turno and hora is null) or hora < now()`. El `or`
   valía para toda la tabla. Hoy ninguna otra fila guarda `lastBatchAt`, así que no fallaba; con una
   que lo guardara, una instancia tomaba esa fila como turno mientras otra tenía el de verdad, y
   corrían dos lotes a la vez (reproducido: con el turno tomado, la pasada volvía a sellar en vez de
   salir `busy`). Era un turno que solo se sostenía si un dato no se repetía.
   - Arreglo: la condición de la hora va entre paréntesis (`reseal.ts`).
   - Prueba: "el turno es solo su fila: otra fila de app_setting con una hora de lote no lo da".
2. **Un lote detenido a la mitad dejaba tomados el turno y los secretos, sin plazo (de
   mantenimiento).** Antes de este arreglo cada secreto se cambiaba con su propia sentencia y un
   proceso detenido no retenía nada. Con el lote en una transacción, una instancia que se queda
   detenida sin morir (un proceso pausado, o una máquina que se cae sin que la base reciba el
   cierre) deja la sesión `idle in transaction` con el turno y las filas ya cambiadas, y la sesión de
   la app no tiene plazo de sesión ociosa. Medido con procesos y la base de verdad: con `kill -9` a
   mitad de lote todo se deshace y la siguiente instancia lo termina; con `SIGSTOP`, las demás
   instancias salen `busy` sin fin y guardar una conexión cuyo secreto ya cambió espera (cortado a
   los 2 y a los 8 segundos por el plazo de quien preguntaba, y seguía tomado).
   - Arreglo: la transacción del lote fija `idle_in_transaction_session_timeout`
     (`RESEAL_IDLE_TIMEOUT_MS`, 30 segundos, solo en esa transacción), como ya hace el almacén
     (`postgres-session.ts`). Para la transacción que migra el equipo decidió lo mismo, que está
     sin construir. La base cierra la sesión detenida, deshace el lote entero y suelta el turno y
     las filas.
   - _Suposición:_ que entre dos sentencias de un lote una instancia sana no tarda más de 30
     segundos (solo vuelve a sellar un secreto, que toma milisegundos). Si tardara más, pierde ese
     lote: se deshace entero, queda `secrets.reseal_error` en el registro y lo reintenta la
     siguiente llamada. Nunca se pierde ni se pisa un secreto.
   - _Lo que este plazo no cubre:_ un lote que espera un candado que tiene otra transacción (alguien
     guardando esa misma conexión). Esa sesión no está ociosa, está esperando; la corta el plazo de
     sentencia del pool de la app, como a cualquier otra. Va entre los menores, con el bloqueo mutuo
     entre el lote y guardar una conexión.
   - Pruebas: "la transacción del lote lleva su plazo de sesión ociosa, y no lo deja puesto en la
     conexión" (la propia base anota el plazo de la sesión que cambia el secreto) y "un lote que se
     queda detenido a la mitad lo corta la base". La segunda no usa plazos propios: espera a que se
     suelte el secreto, y vale igual si la base cortó el lote antes de que llegara a detenerse.
   - El caso general, toda transacción de la app, sigue en otro cambio.
3. **El inventario mandaba retirar la llave vieja mirando algo que no lo dice (de la fase: siguiendo
   el paso se pueden dejar secretos sin abrir).** El paso 5 decía que la llave vieja se retira
   cuando la fila más reciente de cada espacio dice `complete: true`, y que "un espacio al que no
   había nada que cambiar no tiene fila". Pero tampoco tiene fila un espacio al que el lote todavía
   no le llegó (van de a 200, en el orden de las conexiones) ni uno cuyos pendientes solo fallan.
   Reproducido con dos espacios y un lote que alcanza solo para el primero: el primero queda con su
   fila y el segundo sin fila y con todos sus secretos en la llave vieja. Quien retirara la llave
   ahí los dejaba sin abrir. Además el inventario y este ADR decían que lo sellado con `MASTER_KEY`
   vive solo en `connection_secret` y `app_setting`: también lo está la petición de cada consulta en
   cola (`query_job.request`), que la pasada no toca; con la llave vieja retirada, esas consultas
   fallan ("The stored request cannot be read").
   - Arreglo: el paso 5 del inventario manda mirar la base (las dos consultas) y dice qué quiere
     decir y qué no la falta de una fila; el inventario nombra `query_job` entre lo guardado; y este
     ADR se corrigió en "Cómo se sabe hoy…", "Lo que cuesta" y "Para las tareas que siguen".
   - Pruebas: "la fila de un espacio solo cuenta lo suyo, y un espacio al que el lote no llegó no
     tiene fila aunque le falte" (`reseal.test.ts`), y en `config-secrets.test.ts` "se decide mirando
     la base, no la falta de una fila de auditoría" y "el inventario nombra cada lugar donde vive
     algo sellado con la llave maestra".
   - La primera prueba cierra además un hueco: nada comprobaba que la fila de un espacio no llevara
     las cuentas de otro. Poniendo en la fila el `remaining` o el `failed` de toda la instalación, o
     todas las llaves anteriores en `fromKeyIds`, las 19 pruebas del PR pasaban. Ahora dan rojo.
4. **La marca de secreto se perdía al encadenar, y el ADR decía que no (de mantenimiento).** El punto
   10 afirmaba que la marca sobrevive a `.transform`, "comprobado con una prueba". La prueba solo
   cubría `.pick`, y medido es al revés: `markSecret(x).transform(…)`, `.optional()`, `.default(…)`
   y `configSchema.partial()` devuelven un esquema sin la marca. Hoy todas las marcas van por fuera
   y `SECRET_VARIABLES` salía bien; pero `optionalSecret.transform(…)`, que es la forma en que este
   archivo ya escribe `OIDC_NAME` o `MAIL_FROM`, habría sacado la variable de la lista sin aviso.
   - Arreglo: `secretVariablesOf` busca la marca también dentro de lo que el esquema envuelve.
     `markSecret` y `secretVariablesOf` se exportan para su prueba.
   - Prueba: "se lee aunque después de marcar se encadene transform, optional, default o partial".

### Lo que la revisión comprobó y quedó como estaba

- **Las pruebas de main contra el código del PR.** Archivos de prueba que el PR cambió:
  `reseal.test.ts` (existía) y `config-secrets.test.ts` (nuevo, sin versión en main). La versión de
  main de `reseal.test.ts` sobre el código del PR: 5 de 5.
- **El corte y la fila.** Con procesos: `kill -9` a mitad de lote no deja ni un cambio, ni una fila,
  ni el turno tomado. La fila escrita fuera de la transacción, y el cambio escrito fuera de ella,
  dan rojo.
- **Dos instancias.** Con dos procesos, la segunda sale `busy` sin escribir nada. Tomar la fila del
  turno no frena a nadie más: en `app_setting` solo escriben esta pasada y la comprobación de la
  llave, cada una en su fila.
- **Un secreto que sale.** Corrido: `loadConfig` con 17 valores que no validan, entre ellos un
  `DATABASE_URL` y un `REDIS_URL` con la clave dentro (ni el mensaje ni los detalles ni la línea del
  registro la repiten); el ocultador con la clave de una dirección en sus formas con usuario y
  clave, solo clave, y como parámetro; el comando de migrar y `reset-link`, como procesos, con diez
  direcciones con clave que fallan (servidor que no contesta, que no existe, clave equivocada contra
  un Postgres de verdad, puerto que no es número, texto que no es dirección, dirección que no
  valida); y el cliente de Redis con cuatro direcciones con clave contra un servidor que no
  contesta. En ninguno salió la clave. Leído y no corrido: el arranque de la app
  (`instrumentation-node.ts`, que escribe lo mismo que `loadConfig`), y las páginas y rutas, que
  de la configuración solo leen `APP_URL`, `LOG_LEVEL`, `QUERY_RUN_RETENTION_DAYS` y `TICK_SECRET`
  (este, para comparar); `/setup` no lee ninguna. No se corrió un Redis de verdad con la clave
  equivocada: este hilo no tiene uno. Nada vuelca la configuración entera. La marca, en la
  práctica, no cambia nada en ejecución: solo alimenta `SECRET_VARIABLES` y la prueba del
  inventario.
- **El reloj.** Si el reloj de la base retrocede, o un lote corrió con el reloj adelantado, los lotes
  salen `busy` hasta que la hora de la base pasa la guardada. No se pierde ni se repite nada: lo
  nuevo ya se sella con la llave de hoy y lo viejo sigue abriendo. Lo que falta es que se note (va
  entre los menores).
- **Codex** no revisó la punta del PR (falló, sin hilos).
