# 0121. Los servicios de la instalación quedan fuera del alcance de las conexiones

Fecha: 2026-11-23. Estado: aceptada, revisada. Arreglo (N4, frontera F1-5). Toca
dos rutas sensibles: `packages/connectors/src/network/` y `apps/web/src/server/connector-network.ts`.
Lo marcado como propuesta no estaba pedido.

## Qué pasaba

Las redes privadas están abiertas de fábrica (`CONNECTOR_PRIVATE_NETWORKS=allow`, ADR 0025): quien
instala para sí suele tener sus bases en su red. Con eso, una conexión podía apuntar a la base de
la propia app, a su almacén, a su caché o a la app misma. Para entrar necesitaba credenciales, pero
quien administra conexiones podía saber si un puerto responde, probar claves contra la base de la
app y, con el conector de API, pedirle a la app sus rutas desde adentro. El ADR 0025 lo dejaba en
"Lo que cuesta" y la salida era `deny`, que cierra también las bases de la red propia.

## Decisión

### Qué se bloquea

Una lista de los servicios de la instalación, armada al arrancar desde la configuración
(`connectorInstallation`, en `apps/web/src/server/connector-network.ts`). Un destino que lleva a
uno de ellos se rechaza **siempre**, diga lo que diga `CONNECTOR_PRIVATE_NETWORKS`:

| Servicio   | De dónde sale                                                                                            | `CONNECTOR_INSTALLATION_ALLOW` lo abre |
| ---------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `database` | `DATABASE_URL`, leída por el conductor (`readDatabaseTransport`: `?host=`, `PGHOST`, `PGPORT`, socket)   | sí, con `database`                     |
| `files`    | `S3_ENDPOINT` y, con `S3_URL_STYLE=virtual`, `<contenedor>.<servidor>` (`s3RequestHost`, el del almacén) | sí, con `files`                        |
| `cache`    | `REDIS_URL`                                                                                              | sí, con `cache`                        |
| `app`      | `APP_URL`, con el puerto del protocolo si no lo escribe                                                  | sí, con `app`                          |
| `listener` | `PORT` (de fábrica 3000) en esta máquina: donde escucha la app aunque `APP_URL` diga otra cosa           | no                                     |
| `declared` | `CONNECTOR_INSTALLATION_SERVICES`: lo que ninguna variable nombra (en el compose, `app,proxy`)           | no                                     |

Cada servidor se lee de quien conecta, no de una copia de su lógica: si el conductor de Postgres
cambia cómo junta `?host=` con `PGHOST`, la lista cambia con él. Un `S3_ENDPOINT` o un `REDIS_URL`
puestos entran aunque el modo de archivos o de caché no los use. Una entrada sin puerto bloquea el
servidor entero. Una entrada que no se lee, o una `DATABASE_URL` que el conductor no sabe abrir,
detiene el arranque nombrando la variable.

`CONNECTOR_INSTALLATION_ALLOW` es la salida para quien tiene a propósito sus datos en el mismo
servidor que la app (el caso común: el Postgres de la app con otra base de datos de negocio).
Abre solo lo que nombra. El puerto de la app y lo declarado no se abren nunca: quien no quiere
bloquear algo, no lo declara.

### Cómo se compara un destino con la lista (decisión del equipo)

Cuándo se compara por dirección está en una sola función, `comparesByAddress`
(`packages/connectors/src/network/installation.ts`):

- **Por nombre y puerto se compara siempre** (lo sumó la revisión, punto 1; la decisión del equipo
  es cuándo se compara por dirección): el nombre escrito (o el de cada
  salto de una redirección), en una sola forma (`normalizeName`: sin mayúsculas, sin el punto
  final, en ASCII si es internacional), contra los nombres de la lista; y las direcciones del
  destino contra las IP que la configuración trae escritas. No depende de lo que conteste el DNS:
  el nombre de un servicio es ese servicio.
- **Si alguna dirección del destino es privada, compartida o de esta máquina, se compara además
  por dirección resuelta y puerto.** Así no se salta con otro nombre (`db`, `localhost`, una IP) ni
  con otra forma de escribir la dirección. Entre una dirección pública y una privada, gana la
  privada.
- **Si todas son públicas, solo por nombre.** En una dirección pública caben muchos sitios (una
  plataforma, una base administrada, un almacén de una nube): comparar por dirección bloquearía a
  todos los que la comparten. Un nombre compartido no bloquea a otro nombre.

**Esta máquina es un solo destino.** Un servicio que escucha en todas sus direcciones contesta en
cualquiera de ellas: si un servicio de la lista es de esta máquina (un socket, `localhost`,
cualquier dirección de `127.0.0.0/8`, `::1`, `0.0.0.0`, `::`, o un nombre que resuelve a ella), su
puerto se bloquea en `127.0.0.0/8`, `::1` y cada dirección de las interfaces, que se leen en cada
intento.

**Los nombres de la lista se resuelven en cada intento**, con el mismo plazo y la misma
cancelación que el destino. Nada se guarda: un contenedor que vuelve con otra dirección cuenta
desde el intento siguiente. Solo se resuelven cuando hace falta comparar por dirección.

**Un nombre de la lista que no resuelve no se adivina**: el intento se rechaza (`unavailable`) y
el mensaje de la fuente dice de qué variable sale y con qué código falló. El nombre no va en el
mensaje, que lo lee quien prueba una conexión o ejecuta una consulta: va solo al registro
(`connector.installation_unresolved`), con la variable y el código (revisión, punto 2). Dar por
bueno el destino abriría la base cada vez que el DNS falla; tomar lo de la última vez supondría que
no cambió.

### El orden

Lo que se bloquea siempre (metadatos, enlace local, lo que no se enruta) se rechaza sin esperar a
la lista. Después, los servicios de la instalación. Después, `CONNECTOR_BLOCKED_NETWORKS` y las
redes privadas, como en el ADR 0025. Un servicio de la instalación se rechaza con el mismo error
de un destino prohibido (`configuration`, "That destination is not allowed"), y su mensaje dice el
nombre escrito y qué servicio es ("this installation's database"), nunca la dirección resuelta.

### Propuestas (no estaban pedidas)

- `listener`: el puerto de la app en esta máquina, que `APP_URL` no dice cuando delante hay un
  proxy.
- Bloquear el servidor entero cuando una entrada declarada no lleva puerto.
- Anotar en `app.start` cuántos servicios tiene la lista y qué abre la salida.

## Lo que se supone, y qué pasa si falla

- **Que un servicio no cambia de dirección entre la pregunta y la conexión.** Se resuelve en cada
  intento, justo antes de conectar. Si cambia en ese instante, ese intento puede llegar a él con
  las credenciales que haya escrito quien administra la conexión. No se pierde ni se corrompe nada:
  es el mismo alcance que había antes de este arreglo, en una ventana de milisegundos.
- **Que el DNS entrega todas las direcciones de un servicio cada vez que se le pregunta** (lo
  sumó la revisión). El destino y la lista se preguntan por separado. Si un nombre de la lista
  tiene varias direcciones y el DNS reparte una distinta en cada respuesta, un destino escrito con
  una de esas direcciones, o con otro nombre que lleva a ella, puede pasar cuando a la lista le
  tocó otra. El nombre del servicio se rechaza igual, por nombre. No se pierde ni se corrompe nada:
  es el alcance de antes de este arreglo, y necesita la clave del servicio. Se cierra escribiendo
  esas direcciones en `CONNECTOR_INSTALLATION_SERVICES`.
- **Que una base pública dedicada se compara por nombre.** Si la base de la app está en una IP
  pública y la conexión escribe esa IP (u otro nombre que lleva a ella), se alcanza. Necesita su
  clave. Otro cambio (ADR 0125) acota los intentos **de las pruebas de conexión**, que son el camino
  directo de adivinarla: 30 borradores por hora y 60 pruebas por hora por persona (1 440 al día),
  contados entre todos sus espacios. Crear una conexión o cambiar su destino o su clave cuenta en
  los mismos topes ([ADR 0244](0244-creating-or-changing-a-connection-counts-as-testing-it.md)).
  Quien quiera cerrarla escribe su IP en `CONNECTOR_INSTALLATION_SERVICES` o en
  `CONNECTOR_BLOCKED_NETWORKS`.
- **Que el DNS de la app es el de las conexiones.** Si `APP_URL` tiene un nombre que solo resuelve
  afuera (DNS dividido), cada intento hacia una red privada falla con `unavailable` y el nombre de
  la variable. Se arregla poniendo `app` en `CONNECTOR_INSTALLATION_ALLOW` (la app sigue bloqueada
  por `PORT`) o haciendo que el nombre resuelva. La guía de instalación lo dice.
- **Que las interfaces que ve el proceso son las de la máquina.** En un contenedor, la IP del
  anfitrión de Docker no es de las interfaces del contenedor: un servicio publicado en el
  anfitrión y alcanzado por esa IP no cuenta como esta máquina. Se declara en
  `CONNECTOR_INSTALLATION_SERVICES`.

## Lo que cuesta

- Cada intento hacia una red privada resuelve los nombres de la lista (en paralelo, con el plazo
  de la puerta). Hacia una dirección pública no se resuelve nada.
- Un nombre de la lista que no resuelve deja sin conexiones privadas a la instalación hasta que
  resuelva. Es ruidoso a propósito: el mensaje y el registro dicen cuál.
- Quien tiene sus datos en el mismo Postgres que la app ahora tiene que decirlo
  (`CONNECTOR_INSTALLATION_ALLOW=database`). La guía, en [Upgrading](../installation.md#upgrading), lo avisa.

## Cómo se prueba

- `packages/connectors/src/network/installation.test.ts`: la condición de la tarea (base,
  almacén también en estilo virtual, caché, app y su puerto, lo declarado, por nombre, por
  dirección y tras una redirección, con las redes privadas abiertas; otra dirección privada pasa);
  esta máquina por cada forma y por sus interfaces; por nombre en lo público (un nombre compartido
  no bloquea a otro, mayúsculas, punto final, IDN, la IP escrita, público y privado a la vez); un
  servicio que cambia de dirección entre intentos; un nombre que no resuelve; la salida; y que lo
  que se bloquea siempre gana. Y el bloque "revisión": el nombre de un servicio con un
  DNS que reparte o que falla a ratos, un servicio escrito como `0.0.0.0` o `::`, y que ningún
  rechazo entrega un servidor ni una dirección de la configuración.
- `apps/web/src/server/connector-installation.test.ts`: de dónde sale cada servicio, la base que
  abre el conductor (`?host=`, `PGPORT`, socket), la salida, el arranque detenido y el registro.
- `packages/core/src/config-installation.test.ts`, `installation-services.test.ts`,
  `packages/db/src/transport-port.test.ts` y `packages/platform/src/files/s3-host.test.ts`: la
  forma de las variables, el puerto del conductor y el servidor del almacén.
- El recorrido `apps/web/e2e/servicios-de-la-instalacion.spec.ts`, contra la instalación con
  correo (la protección entera): una conexión de Postgres hacia la base de la app, por su nombre y
  por `127.0.0.1`, y hacia la propia app, falla en el primer paso con su motivo; una guardada por la
  API hacia la base (guardar no sale a la red) falla al probarla; otro puerto de la misma máquina
  pasa ese paso. Las instalaciones de los recorridos `FLOWS` y `FLOWS_SERVERLESS` llevan
  `CONNECTOR_INSTALLATION_ALLOW=database`, porque sus fuentes viven en el Postgres de la app.

## Para las tareas que siguen

- Quien agregue un servicio a la instalación (otro almacén, un servicio de correo propio, una cola)
  lo suma a `connectorInstallation` con el servidor que lee quien conecta, y le da un nombre en
  `InstallationService` y en `INSTALLATION_SERVICE_VARIABLES`. Si la instalación puede querer
  alcanzarlo, va también en `INSTALLATION_ALLOWABLE`.
- Un conector nuevo no hace nada: la puerta revisa la lista en `endpoint` y en cada salto de
  `fetch`. Un controlador que descubre servidores por su cuenta sigue la regla del ADR 0025.
- Una prueba o un arnés que arma la puerta sin `installation` no tiene lista: es lo que reciben las
  pruebas de conectores, a propósito.
- Si cambia la regla de cuándo comparar además por dirección, cambia `comparesByAddress` y nada
  más. Por nombre se compara siempre, en `installationServiceOf` (`guarded-network.ts`), antes de
  resolver la lista: eso lo puso la revisión y no es parte de la decisión del equipo.

## Cambios de la revisión

Revisó: Fable 5.2, esfuerzo alto, el 23-nov-2026 (PR de revisión sobre `claude/arreglo-164`). No
pasaba sin graves: tres, los tres de la fase (rompen la promesa aprobada) y los tres arreglados,
cada uno con una prueba que falla sin el arreglo.

1. **El nombre de la base pasaba con un DNS que reparte (promesa: "por nombre").** Un destino con
   una dirección privada se comparaba solo por dirección. El destino y la lista se preguntan por
   separado: si el DNS contesta una dirección a uno y otra a la otra (un servicio con varias
   direcciones repartidas de a una, o un cambio entre las dos preguntas), no coinciden, y el mismo
   nombre que trae `DATABASE_URL` pasaba. Ahora el nombre se compara siempre, antes de resolver la
   lista (`installationServiceOf`, en `guarded-network.ts`): el nombre de un servicio es ese
   servicio, resuelva a lo que resuelva, y se rechaza con el error de destino prohibido aunque la
   lista no se pueda resolver. Lo que el nombre no puede cerrar (la dirección escrita, u otro
   nombre, con ese mismo DNS) quedó en "Lo que se supone".
2. **El mensaje de "no resuelve" entregaba el servidor de la base (promesa: el rechazo no dice
   más).** Decía `<servidor>, from DATABASE_URL, could not be resolved`. Ese mensaje de la fuente
   lo lee quien prueba una conexión (`connection.manage`) y quien ejecuta una consulta y ve la
   conexión entera (`query.edit`): con el DNS caído, cualquiera de ellos veía el servidor de la
   base, del Redis o de lo declarado. Ahora dice la variable y el código, y que el registro de la
   instalación nombra el servidor; el nombre va solo al registro, que ya lo anotaba.
3. **Un servicio escrito como `0.0.0.0` o `::` quedaba abierto por `127.0.0.1` (promesa: "por
   dirección").** `postgres://…@0.0.0.0:5432/…` es una dirección que la configuración acepta y a la
   que el conductor conecta: llega a esta máquina. La lista la guardaba como una dirección
   cualquiera, que ningún destino iguala (como destino se bloquea siempre), y `127.0.0.1:5432` y
   `localhost:5432` pasaban. Ahora `hostOf` (`installation.ts`) la cuenta como esta máquina, igual
   que cualquier dirección de `127.0.0.0/8` y sus formas en IPv6.

Lo que la revisión deja escrito y no cambió:

- **El rechazo dice qué servicio es** ("this installation's database"), y queda así: lo decidió
  el orquestador el 23-nov-2026, al consultarle la revisión. La regla es que el mensaje de la
  fuente nunca trae un servidor ni una dirección que la persona no haya escrito; decir qué es lo
  que ella escribió está bien, y era parte del diseño aprobado. Callar el servicio casi no
  protege: con las redes privadas abiertas, un destino privado rechazado ya es un servicio de la
  instalación, y el puerto dice cuál. Esa regla tiene ahora su prueba ("ningún rechazo le entrega
  a la persona un servidor ni una dirección de la configuración").
- **Los menores**, para un issue: no hay recorrido con la protección entera en serverless ni en la
  prueba de la imagen (los dos llevan la salida `database`); un aviso en el registro por cada
  intento y por cada nombre que no resuelve; con `deny` o una lista de rangos, un destino privado
  que la regla igual rechaza espera a la lista y puede contestar `unavailable`; la lista se
  resuelve entera aunque solo importen las entradas del puerto del destino; y la fila `RS-02`
  nombra lo que queda solo para la base, cuando vale igual para la app y el almacén en una
  dirección pública.

## Nota (24-nov-2026): el archivo remoto

La revisión de la frontera F1-4 (el registro interno, grave 1) mostró que, con esta
regla de fábrica, un enlace del archivo remoto (tarea 22) lee como tabla cualquier servicio de la red
interna que no sea de la instalación y no pida clave. Por ejemplo, un panel o un servidor de archivos.
La tarea 22 decía "un destino interno se rechaza". El equipo decidió que manda esta regla. "Destino
interno" quiere decir lo que la regla de la instalación no permite. El plan y el ADR 0108 lo dicen
desde ese día. La prueba que arma la puerta como la app, con la configuración de fábrica, va en otro
cambio.
