# Inventario de llaves y secretos de una instalación

Este documento lista cada llave y cada secreto que una instalación de Mixto Lab lee o deriva, con su
algoritmo, dónde vive y cómo se rota. Responde al requisito SC-05 de la
[lista de control](lista-de-control.md) y a la línea S14 del registro interno.
La decisión de cómo se mantiene está en el [ADR 0113](../adr/0113-la-rotacion-en-la-auditoria-y-el-inventario-de-llaves.md).

**Este inventario se comprueba solo.** La prueba `packages/core/src/config-secrets.test.ts` lee
`packages/core/src/config.ts` y falla si una variable que la configuración lee no está nombrada
aquí, en una de las dos secciones siguientes. Cuáles son secretas lo dice `config.ts`: toda
variable secreta se declara allí con `markSecret` (o `secret`, u `optionalSecret`) y la lista
`SECRET_VARIABLES` sale de esa declaración, también para una dirección con la clave dentro como
`DATABASE_URL`. Al agregar una variable de configuración hay que decidir en qué sección va: si es un
secreto, se marca en `config.ts` y va en la primera sección, con las cuatro columnas llenas; y lo
que aparece en la primera sección tiene que estar marcado en `config.ts`. Como segunda red, una
variable cuyo nombre dice que es un secreto (`SECRET`, `PASSWORD`, `TOKEN`, `KEY`…) y no está
marcada también da rojo.

Reglas que valen para todos:

- Ningún secreto va en el repo, en una imagen ni en un registro. `deploy/server/install.sh` escribe
  el `.env` con `umask 077` y secretos nuevos al azar.
- Los respaldos de la base no llevan `MASTER_KEY` (`deploy/server/backup.sh`): sin ella un respaldo
  restaurado no abre los secretos guardados. Se guarda aparte, fuera de la máquina.
- Cada secreto tiene un solo trabajo: la configuración rechaza que `AUTH_SECRET`, `TICK_SECRET` y
  `MASTER_KEY` sean iguales entre sí.
- Los textos con secretos pasan por el ocultador del registro (`redact`, `scrub`) antes de
  llegar a un registro, a la auditoría o a un error.

## Secretos de la configuración

| Variable               | Algoritmo y uso                                                                                                                                                                                                                                                                                      | Dónde vive                                                                                                                                                                                                                                                                           | Cómo se rota                                                                                                                                                                                                                                                                                                    |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MASTER_KEY`           | Llave maestra, `identificador:base64` de 32 bytes al azar. De ella se deriva, con HKDF-SHA256, una llave por uso (hoy `stored-secrets`); el cifrado es AES-256-GCM con un número al azar de 96 bits por sellado (`packages/core/src/secrets.ts`).                                                    | `.env` de la instalación (modo servidor) o la variable del entorno (modo serverless). Una copia fuera de la máquina y fuera de los respaldos. Lo que cifra vive en la base: `connection_secret`, `app_setting` y, mientras una consulta larga está en cola o corriendo, `query_job`. | Llave nueva con identificador nuevo; la vieja pasa a `MASTER_KEY_READ_ONLY`; cada llamada de tareas vuelve a sellar un lote de hasta 200 secretos y deja su fila `secrets.resealed` en la auditoría; cuando no queda nada con la vieja, se retira. Paso a paso, abajo, en "Rotar la llave maestra".             |
| `MASTER_KEY_READ_ONLY` | Llaves anteriores, con la misma forma que `MASTER_KEY`, separadas por comas. Solo abren lo ya sellado; nunca sellan.                                                                                                                                                                                 | Igual que `MASTER_KEY`.                                                                                                                                                                                                                                                              | Se agrega la llave vieja al rotar y se quita al terminar el recifrado. Con varias instancias, la llave nueva entra primero aquí en todas y recién después pasa a `MASTER_KEY`.                                                                                                                                  |
| `AUTH_SECRET`          | Secreto de al menos 32 caracteres. Firma la cookie de sesión (Better Auth, ADR 0007). De él se derivan otras llaves (ver "Llaves derivadas"): entre ellas la de los datos de paso de la entrada con proveedor de identidad, la de los roles del almacén y la de la huella de lo que manda un agente. | `.env` o variable del entorno. Solo en memoria de la app: no se guarda en la base.                                                                                                                                                                                                   | Se cambia el valor y se reinician todas las instancias a la vez. Cierra todas las sesiones y las entradas con proveedor a medias, y cambia las claves de los roles del almacén: el almacén las vuelve a fijar en la base la primera vez que usa el lugar de cada conexión. No toca lo cifrado con `MASTER_KEY`. |
| `TICK_SECRET`          | Secreto de al menos 32 caracteres. Autoriza cada llamada del programador a `POST /api/internal/tick` (`Authorization: Bearer`); se compara por la huella SHA-256 de cada lado con una comparación de tiempo constante.                                                                               | `.env` o variable del entorno de la app, y la configuración del programador que llama (el de la plataforma o uno externo).                                                                                                                                                           | Se cambia en la app y en el programador. Mientras no coincidan, las llamadas reciben 401 y las tareas no corren. No hay nada guardado que convertir.                                                                                                                                                            |
| `OIDC_CLIENT_SECRET`   | Secreto de cliente que el proveedor de identidad da a la instalación; Mixto Lab lo manda al proveedor, por https, al canjear el código de entrada.                                                                                                                                                   | `.env` o variable del entorno. No se guarda en la base.                                                                                                                                                                                                                              | Se genera uno nuevo en el proveedor, se cambia la variable y se reinicia. Quien ya entró conserva su sesión.                                                                                                                                                                                                    |
| `SMTP_PASSWORD`        | Contraseña del servidor de correo. Va solo con cifrado: la configuración rechaza `SMTP_SECURITY=none` si hay usuario.                                                                                                                                                                                | `.env` o variable del entorno. No se guarda en la base.                                                                                                                                                                                                                              | Se cambia en el servidor de correo, después en la variable, y se reinicia. Mientras tanto no salen correos y la recuperación de contraseña pasa por un administrador.                                                                                                                                           |
| `S3_SECRET_ACCESS_KEY` | Clave secreta del servicio de archivos con protocolo S3 (firma de las peticiones, la que fije el servicio). Va con `S3_ACCESS_KEY_ID`.                                                                                                                                                               | `.env` o variable del entorno. No se guarda en la base.                                                                                                                                                                                                                              | Se crea un par nuevo en el servicio, se cambian las dos variables y se reinicia, y recién entonces se borra el par viejo. Los archivos ya guardados no cambian.                                                                                                                                                 |
| `DATABASE_URL`         | Dirección de la base, con la contraseña del usuario de la app dentro. La instalación en servidor la crea al azar (24 bytes en hex, `POSTGRES_PASSWORD`). El algoritmo de la contraseña lo fija el servidor de la base.                                                                               | `.env` o variable del entorno. En la base solo vive su verificador.                                                                                                                                                                                                                  | Se cambia la contraseña del usuario en la base, después la variable, y se reinicia. Con varias instancias se pasan de a una solo si la base acepta las dos contraseñas; si no, se reinician a la vez.                                                                                                           |
| `REDIS_URL`            | Dirección de Redis, con su clave si la lleva. Solo con `CACHE_DRIVER=redis`.                                                                                                                                                                                                                         | `.env` o variable del entorno.                                                                                                                                                                                                                                                       | Se cambia la clave en Redis, después la variable, y se reinicia. La caché se pierde si se cambia el servicio, sin más efecto: se vuelve a llenar.                                                                                                                                                               |

## Variables de la configuración que no son secretas

Se nombran aquí para que cada variable que lee `config.ts` esté en una sección o en la otra. El
nombre de usuario de un servicio y el identificador de una llave de acceso no son secretos, pero
tampoco se imprimen en los registros más de lo necesario.

- `DATABASE_POOL_MAX`, `DATABASE_CONNECT_TIMEOUT_SECONDS`, `DATABASE_QUERY_TIMEOUT_SECONDS`,
  `DATABASE_LONG_QUERY_TIMEOUT_SECONDS`, `DATABASE_KEEPALIVE_SECONDS`
- `APP_URL`, `PORT`
- `CLIENT_IP_HEADER`, `TRUSTED_PROXIES`
- `SESSION_MAX_AGE_HOURS`, `SESSION_MAX_PER_ACCOUNT`
- `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_NAME`, `OIDC_SCOPES`
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURITY`, `SMTP_USER`, `MAIL_FROM`
- `RUN_MODE`, `INSTANCE_COUNT`
- `CACHE_DRIVER`, `REDIS_CONNECT_TIMEOUT_SECONDS`, `REDIS_COMMAND_TIMEOUT_SECONDS`,
  `REDIS_KEEPALIVE_SECONDS`
- `FILES_DRIVER`, `FILES_DIR`
- `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_URL_STYLE`, `S3_ACCESS_KEY_ID`
- `CONNECTOR_PRIVATE_NETWORKS`, `CONNECTOR_BLOCKED_NETWORKS`, `CONNECTOR_INSTALLATION_SERVICES`,
  `CONNECTOR_INSTALLATION_ALLOW`
- `PLAINTEXT_NETWORKS`
- `NODE_TLS_REJECT_UNAUTHORIZED` (es de Node; la app solo la lee para no arrancar con `0`)
- `ENABLE_TEST_WIDGETS` (solo para probar la app, ADR 0166)
- `QUERY_MAX_ROWS`, `QUERY_TIMEOUT_SECONDS`, `QUERY_MAX_RESULT_MB`, `QUERY_MAX_READ_GB`
- `UPLOAD_MAX_MB`, `MATERIALIZATION_MAX_ROWS`
- `SAVED_DATASET_MAX_ROWS`, `SAVED_DATASET_MAX_MB`, `SAVED_DATASETS_WORKSPACE_MAX_MB`
- `QUERY_MAX_CONCURRENT`, `QUERY_QUEUE_MAX`, `QUERY_QUEUE_WAIT_SECONDS`
- `QUERY_MAX_PER_PERSON`, `QUERY_QUEUE_PER_PERSON`, `QUERY_JOBS_PER_PERSON`
- `MATERIALIZATION_POOL_MAX`, `MATERIALIZATION_POOL_MAX_PER_SPACE`
- `QUERY_JOB_TIMEOUT_SECONDS`, `QUERY_JOB_RESULT_HOURS`
- `INSTALLATION_SIZE`, `SHAPE_WORKERS`, `SHAPE_WORKER_MEMORY_MB`, `SHAPE_ROWS_MB`
- `QUERY_CACHE_DEFAULT_SECONDS`, `QUERY_CACHE_MAX_AGE_HOURS`, `QUERY_CACHE_INLINE_MAX_KB`
- `AGENT_DATA_OUTPUT_DEFAULT`
- `QUERY_RUN_RETENTION_DAYS`
- `OIDC_CALLBACK_MAX_PER_FLOW`, `OIDC_CALLBACK_MAX_FAILURES_PER_ADDRESS`, `OIDC_CALLBACK_MAX_FAILURES`
- `OIDC_START_MAX_PER_ADDRESS`, `OIDC_DISCOVERY_RETRY_SECONDS`
- `CONNECTION_TEST_MAX_PER_PERSON`, `CONNECTION_TEST_MAX_PER_PERSON_AND_CONNECTION`,
  `CONNECTION_TEST_MAX_PER_CONNECTION`, `CONNECTION_DRAFT_MAX_PER_PERSON`,
  `CONNECTION_DRAFT_MAX_PER_WORKSPACE`
- `LOG_LEVEL`

## Llaves derivadas y secretos guardados

No son variables de configuración: las deriva o las guarda la propia app. Se rotan con la variable
de la que salen.

| Qué                                              | Algoritmo                                                                                                                                                                                                                                                                              | Dónde vive                                                                                                            | Cómo se rota                                                                                                                                                                                                                                     |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Llave de uso de los secretos guardados           | HKDF-SHA256 de `MASTER_KEY`, con la etiqueta `mixto/secret-box/v1:stored-secrets`. Cada uso tiene la suya: lo sellado para un uso no abre en otro.                                                                                                                                     | Solo en memoria, no exportable (`packages/core/src/secrets.ts`).                                                      | Con `MASTER_KEY`.                                                                                                                                                                                                                                |
| Secretos de las conexiones (contraseñas, llaves) | AES-256-GCM, formato `mxs1.<llave>.<número>.<datos>`. Cada sellado va atado a su espacio, conexión y campo: copiado a otra fila no abre.                                                                                                                                               | Base de datos, tabla `connection_secret` (ADR 0024).                                                                  | Con `MASTER_KEY`: la pasada de recifrado los vuelve a sellar con la llave de hoy y deja su fila en la auditoría.                                                                                                                                 |
| Comprobación de la llave maestra                 | Un texto conocido sellado con la llave de hoy (AES-256-GCM, formato `mxs1`).                                                                                                                                                                                                           | Base de datos, `app_setting`, clave `secrets.key_check`.                                                              | Con `MASTER_KEY`: se vuelve a sellar sola en la primera llamada de tareas con la llave nueva.                                                                                                                                                    |
| Petición de una consulta en cola                 | AES-256-GCM, formato `mxs1`, atada a su espacio y a su consulta. Lleva los valores de los parámetros, que no se guardan en claro.                                                                                                                                                      | Base de datos, `query_job`, columna `request`, desde que la consulta entra a la cola hasta que termina; ahí se borra. | Con `MASTER_KEY`. La pasada de recifrado no la toca y no deja fila: lo nuevo se sella con la llave de hoy y lo anterior se va solo cuando su consulta termina. Si la llave vieja se retira antes, esa consulta falla y hay que pedirla de nuevo. |
| Llave de los datos de paso de la entrada         | SHA-256 de `mixto/auth-flow/v1:<AUTH_SECRET>` como llave AES-256-GCM, con identificador `auth` y uso `auth-flow`.                                                                                                                                                                      | Solo en memoria. Los datos que protege viajan en cookies de vida corta.                                               | Con `AUTH_SECRET`: invalida las entradas con proveedor que estén a medias.                                                                                                                                                                       |
| Claves de los roles de lectura del almacén       | Secreto de rol: SHA-256 de `mixto/materialization-role/v1:<AUTH_SECRET>`. Clave de cada rol: HMAC-SHA256 de ese secreto sobre `password`, un separador y el nombre del rol, en base64url. La base guarda su verificador SCRAM-SHA-256 (4096 iteraciones, sal derivada del mismo modo). | La app no las guarda: las deriva cada vez. La base guarda el verificador de cada rol (`mixto_reader_*`).              | Con `AUTH_SECRET`: el almacén vuelve a fijar la clave de cada rol (`alter role … password`) cuando prepara el lugar de la conexión, la primera vez que lo usa tras reiniciar.                                                                    |
| Contraseñas de las personas                      | scrypt con el costo que recomienda OWASP (N = 2^17, r = 8, p = 1), en formato PHC con los parámetros a la vista. Un hash más débil entra y se rehace al iniciar sesión.                                                                                                                | Base de datos, en la cuenta de cada persona.                                                                          | La cambia cada persona desde su cuenta, o un administrador con un enlace de recuperación. Subir el costo del hash rehace cada contraseña al entrar.                                                                                              |
| Llave de la huella de lo que manda un agente     | SHA-256 de `mixto/agent-input/v1:<AUTH_SECRET>`. Firma con HMAC-SHA256 la entrada de cada llamada a una herramienta, para reconocer repetidas sin guardarla (ADR 0262).                                                                                                                | Solo en memoria. La huella va al registro técnico.                                                                    | Con `AUTH_SECRET`: las huellas de antes y las de después dejan de poder compararse. No se pierde nada más.                                                                                                                                       |
| Llaves de los agentes                            | `mixto_key_` más 32 bytes al azar en base64url. Se guarda su huella SHA-256 y sus últimas cuatro letras (ADR 0259).                                                                                                                                                                    | Base de datos, `agent_grant`. La llave entera la tiene solo quien la creó.                                            | La persona crea otra y revoca la anterior. Vencen solas, en un año a lo más. Cambiar o recuperar la contraseña no las revoca. Un administrador puede revocar todas las del espacio.                                                              |

## Rotar la llave maestra

1. Generar una llave nueva con un identificador nuevo: `openssl rand -base64 32`, escrita
   `k2:<llave>`. El identificador es una etiqueta que se elige (de 1 a 32 letras minúsculas, dígitos,
   `-` o `_`): **nunca se saca de la llave**. Viaja en cada texto sellado y en la auditoría.
2. Con una sola instancia, poner `MASTER_KEY=k2:…` y `MASTER_KEY_READ_ONLY=k1:…` y reiniciar. Con
   varias, primero agregar `k2` a `MASTER_KEY_READ_ONLY` en todas, y después pasarla a `MASTER_KEY`.
3. Desde entonces todo lo nuevo se sella con `k2`. Cada llamada al punto de entrada de tareas vuelve
   a sellar hasta 200 secretos con `k2`. Si dos instancias llaman a la vez, una hace el lote y la
   otra lo deja para la siguiente llamada.
4. **Cada lote que cambió algo deja una fila `secrets.resealed` en la auditoría del espacio**
   (Configuración, Auditoría): la hora la pone la base; el autor queda vacío porque lo hizo la tarea;
   el detalle dice cuántos secretos se volvieron a sellar, cuántos no abrieron (`failed`), cuántos
   siguen con otra llave (`remaining`), de qué llaves a cuál (por su identificador, nunca la llave) y
   `complete`, que es verdadero solo si en ese espacio no quedó nada con otra llave. La fila se
   escribe en la misma transacción que los cambios del lote: si el lote se corta, no queda ni la
   fila ni los cambios. Si la instancia que lo corre se queda detenida a la mitad, la base cierra
   su sesión a los 30 segundos y deshace el lote entero; lo hace la siguiente llamada.
5. **Cuándo retirar la llave vieja: cuando en la base no queda nada sellado con ella.** Se mira en
   la base, con el identificador de la llave vieja (`k1` en este ejemplo):

   ```sql
   select key_id, count(*) from connection_secret group by key_id;
   select count(*) from query_job where split_part(request, '.', 2) = 'k1';
   ```

   La primera tiene que traer solo la llave de hoy. La segunda tiene que dar cero: cuenta las
   consultas que estaban en cola o corriendo al rotar, que se van solas al terminar.

   **La auditoría es la constancia de lo que se rotó, no la señal para retirar la llave.** Un espacio
   sin fila `secrets.resealed` puede tener secretos con la llave vieja: porque el lote todavía no le
   llegó (van de a 200 por llamada, en el orden de las conexiones) o porque los suyos no abren.
   Tampoco alcanza con que la última fila de un espacio diga `complete: true`: habla solo de ese
   espacio.

   Si la primera consulta sigue trayendo la llave vieja y el número no baja con las llamadas
   siguientes, quedó algo que no abre (`secrets.reseal_failed` en el registro, y `failed` en la fila del
   espacio si tiene una) o que selló una llave que la instalación ya no tiene: ese secreto se escribe de
   nuevo desde la pantalla de conexiones. Quitar `k1` antes de eso deja ese secreto sin abrir.
6. Quitar `k1` de `MASTER_KEY_READ_ONLY` y reiniciar.

Perder la llave maestra es perder lo cifrado: no hay forma de recuperarlo. Ver
[restaurar.md](../despliegue/restaurar.md).
