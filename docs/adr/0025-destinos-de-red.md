# 0025. Destinos de red de los conectores

Fecha: 2026-11-18. Estado: propuesta del constructor, revisada en otra sesión el mismo día
(ver "Cambios de la revisión", al final). Tarea 4 de F1. Lo marcado como propuesta no estaba
pedido. Puesto al día el 2026-11-23 con la regla 3 del plan (ADR 0121): ver "Los servicios
de la propia instalación", al final.

Lo pedido: validar el destino de red después de resolver el nombre y antes de conectar.
Las direcciones de metadatos de nube y las de enlace local se bloquean siempre. Las redes
privadas se permiten o no según un ajuste de la instalación, y por defecto se permiten
(decisión cerrada del plan: quien instala para sí mismo suele tener sus bases en su red). Queda
terminada cuando las direcciones de metadatos se bloquean siempre, también tras una redirección
o un nombre que resuelve a ellas.

## Decisión

**Una sola puerta a la red** (`@mixto/connectors/network`, `createGuardedNetwork`). Es la
`ConnectorNetwork` del contrato (ADR 0022) con sus dos caminos:

- `endpoint({ host, port })`, para los controladores que abren su propio socket (una base de
  datos). Resuelve el nombre a **todas** sus direcciones, revisa cada una y devuelve la primera
  dirección revisada, escrita de nuevo a partir de lo que se leyó, junto con el nombre escrito
  (`serverName`), que es contra el que se comprueba el certificado. El conector se conecta a esa dirección, no al nombre: un nombre que
  cambia de dirección entre la revisión y la conexión no salta la regla.
- `fetch(url, init)`, para las fuentes por HTTP. Revisa el destino igual que `endpoint` y se
  conecta a la dirección revisada. **Sigue las redirecciones por su cuenta**, y cada salto pasa
  por la misma revisión que el primero. Si un nombre resuelve a varias direcciones y una sola
  está prohibida, no se usa. La conexión sale directo de este proceso, con agentes propios: no
  usa el agente global de Node ni un intermediario que el entorno le haya puesto.

**Clases de direcciones** (`addresses.ts`). La revisión mira la dirección ya resuelta, nunca el
texto escrito: `2130706433`, `0x7f.1` o un nombre que apunta a una dirección interna terminan
en la misma revisión. Una IPv6 que lleva una IPv4 adentro (IPv4 escrita como IPv6, NAT64,
6to4, ISATAP) vale la más restrictiva de las dos.

| Clase                                  | Qué cae ahí                                                                                                                      | Regla                                                                                       |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `metadata`                             | Las direcciones conocidas donde una nube entrega credenciales, también las que caen en rangos privados, compartidos o públicos   | Bloqueada siempre                                                                           |
| `link_local`                           | `169.254.0.0/16`, `fe80::/10` y toda IPv6 con zona                                                                               | Bloqueada siempre                                                                           |
| `unspecified`, `multicast`, `reserved` | `0.0.0.0/8`, `::`, multidifusión, documentación, pruebas de rendimiento, difusión, `240.0.0.0/4`, y la IPv6 fuera de lo asignado | Bloqueada siempre                                                                           |
| `loopback`, `private`, `shared`        | Esta máquina, `10/8`, `172.16/12`, `192.168/16`, `fc00::/7`, `100.64.0.0/10`                                                     | Según `CONNECTOR_PRIVATE_NETWORKS`, salvo los servicios de la instalación (ADR 0121)        |
| `public`                               | Todo lo demás                                                                                                                    | Permitida, salvo `CONNECTOR_BLOCKED_NETWORKS` y los servicios de la instalación, por nombre |

**El ajuste de la instalación** (`core`, `config.ts`):

- `CONNECTOR_PRIVATE_NETWORKS`: `allow` (por defecto), `deny`, o una lista de direcciones o
  rangos privados que sí se alcanzan.
- `CONNECTOR_BLOCKED_NETWORKS`: rangos que se bloquean además, públicos o privados.

La configuración revisa la forma al arrancar, y el arranque arma la regla de una vez: si un
rango no se puede leer, la app no arranca y el error nombra la variable.

**Los conectores no salen a la red por su cuenta.** `scripts/check-deps.mjs` suma la regla 5:
el código de `@mixto/connectors` (fuera de `src/network/`) y de todo paquete `@mixto/connector-*`
no importa `net`, `tls`, `http`, `https`, `http2`, `dns`, `dgram` ni `undici`, ni llama al
`fetch` global, `WebSocket`, `XMLHttpRequest` o `EventSource`. Pide la red a su contexto. No
vale para los archivos de prueba (`*.test.*`), que levantan servidores de mentira en la propia
máquina (propuesta de la revisión de la tarea 5, ADR 0026).

**La app arma una red por proceso** (`apps/web/src/server/connector-network.ts`,
`getConnectorNetwork`), con la regla de la configuración. Es la que reciben el servicio de
conexiones (ADR 0024) y las tareas que abran una sesión.

**Ningún error escribe la dirección entera.** Una dirección puede traer una credencial (en el
usuario, en la ruta o en un parámetro como `?token=`), y el ADR 0024 dejó esa regla para esta
tarea. La puerta no escribe nada en el registro, y sus errores nombran solo el servidor: una
dirección que no se puede leer, una con usuario, un destino prohibido, un nombre que no existe,
un servidor que no atiende o una redirección que no se puede leer no traen ni la ruta ni los
parámetros. El error de `URL`, que sí trae la dirección entera, no se guarda como causa.

## Propuestas (no estaban pedidas)

- **Se bloquean siempre también las direcciones que no se enrutan** (documentación, pruebas de
  rendimiento, difusión, multidifusión, la IPv6 sin asignar), no solo metadatos y enlace local.
  Ninguna base de verdad vive ahí, y algunas sirven para llegar a lugares raros.
- **Las direcciones de metadatos conocidas se nombran una por una**, porque varias no son de
  enlace local (caen en rangos privados, compartidos o públicos) y un ajuste que abre esas redes
  no debe abrirlas.
- **La lista de rangos bloqueados** (`CONNECTOR_BLOCKED_NETWORKS`), para quien quiere dejar
  afuera una parte de su red, o la base de la propia instalación, sin cerrar todo.
- **Las redirecciones**: a lo más 5; `303`, y `301`/`302` de un `POST`, siguen como `GET` sin
  cuerpo; `307` y `308` repiten el método y el cuerpo. Al pasar a otro origen no se lleva
  `authorization`, `cookie` ni `proxy-authorization`. `redirect: "manual"` devuelve la
  redirección sin seguirla y `redirect: "error"` falla.
- **`fetch` acepta solo `http` y `https`, sin usuario ni contraseña en la dirección**, y corta
  una petición sin respuesta a los 30 segundos.
- **Un destino prohibido es un error de configuración de la fuente** (`SourceError` de clase
  `configuration`, "That destination is not allowed"). El mensaje de la fuente dice el nombre y
  la clase de dirección, nunca la dirección a la que resolvió.
- **La regla de `check-deps`** contra la salida a la red por fuera de la puerta.

## Lo que cuesta

- **La lista de direcciones de metadatos no puede ser completa.** Están las conocidas, pero hay
  nubes que entregan los metadatos en una dirección cualquiera de su red privada (la del
  enrutador de la red, por ejemplo). Quien instala ahí la suma a `CONNECTOR_BLOCKED_NETWORKS`;
  la guía de instalación lo dice.
- **Los conectores no salen por el intermediario del entorno.** En una red que solo deja salir
  por un intermediario, las fuentes de afuera no se alcanzan. Pasar por él es un transporte, y
  si se suma debe revisar el destino del otro lado.
- Las clases que se bloquean siempre no tienen ajuste que las abra. Una instalación con una
  base en un rango de esos (hay redes internas armadas sobre `198.18.0.0/15` o `240.0.0.0/4`)
  no puede conectarla. Si aparece el caso, ese rango pasa a la clase privada.
- De un nombre con varias direcciones se usa la primera. Si esa no atiende, no se prueba la
  siguiente.
- Con el valor por defecto, una conexión puede apuntar a cualquier cosa de la red privada que no
  sea un servicio de la propia instalación (desde otro cambio, ver al final). Para entrar necesita sus
  credenciales, pero puede saber si un puerto responde. La guía de instalación dice cuándo usar
  `deny` o una lista.
- Un nombre que resuelve a una dirección permitida y a otra prohibida no se usa, aunque la
  permitida sea la buena.
- La revisión de `check-deps` lee el texto: no ve un `fetch` guardado en otra variable o
  traído por una dependencia de terceros. Es una barrera para los errores, no para alguien que
  quiere saltarla; el resto lo cubre la revisión de cada conector.
- `fetch` arma la respuesta a partir de `node:http`: no habla HTTP/2 y no descomprime solo.

## Para las tareas que siguen

- **Tarea 6 (rutas y pantallas).** Arma el servicio de conexiones con `getConnectorNetwork()`.
  Un destino prohibido llega como el diagnóstico de la prueba, con su mensaje de la fuente.
- **Tareas de conectores (9 y las de cada fuente).** El controlador pide `endpoint` y se conecta
  a `host` con `serverName` para el certificado; no resuelve el nombre por su cuenta. Las de
  HTTP usan `context.network.fetch`.
  - Un controlador que descubre servidores por su cuenta (los nodos de un grupo, un registro de
    nombres, una dirección que entrega la propia fuente) se salta la puerta: eso se apaga, o
    cada servidor descubierto pasa por `endpoint` antes de conectar.
  - Al pasar a otro origen, `fetch` quita `authorization`, `cookie` y `proxy-authorization`,
    pero no conoce una credencial que viaje en otra cabecera o en el cuerpo, y `307` y `308`
    repiten el cuerpo. La petición que lleve una credencial así va con `redirect: "error"`.

## Cómo se prueba

- **La condición de la tarea**, en `guarded-network.test.ts`: las direcciones de metadatos se
  bloquean en todas sus formas (IPv4, IPv6, IPv4 dentro de IPv6, NAT64, 6to4), por un nombre que
  resuelve a ellas, tras una redirección con cada código, tras una cadena de redirecciones, con
  un nombre que cambia de dirección entre la revisión y la conexión, y con las redes privadas
  abiertas de par en par.
- `guarded-network.test.ts` (24 pruebas tras la revisión) usa un servidor HTTP local y un
  resolvedor de mentira. Tres de ellas buscan una credencial puesta en la dirección en todo el
  texto de cada error, causas incluidas, en cada camino de falla y tras una redirección;
  `addresses.test.ts` (14) cubre leer direcciones, escribirlas de nuevo, sus clases y la regla.
- `guarded-network.tls.test.ts` (3): por una conexión segura, con un certificado de prueba.
- `connector-network.test.ts` en la app: la red armada desde las variables, con `allow`,
  `deny`, una lista y rangos bloqueados. `config.test.ts` y `instrumentation-node.test.ts`:
  el ajuste mal escrito no deja arrancar.
- `check-deps.test.mjs`: un conector que importa `node:net` o llama al `fetch` global no pasa.

## Cambios de la revisión

Revisión en frío del 2026-11-18, en otra sesión, con el modelo revisor del plan. La condición
de la tarea se cumplía para todo lo que su prueba conocía: las formas raras de escribir una
dirección (un número, hexadecimal, octal, IPv4 dentro de IPv6), un nombre que resuelve a una
dirección prohibida, cada redirección y el cambio de DNS entre revisar y conectar quedan
cerrados por diseño, porque se revisa la dirección resuelta y se conecta a esa. La revisión
buscó por dónde la conexión podía no ir a la dirección revisada y qué direcciones faltaban.
Lo que encontró quedó cerrado y con prueba que falla con el código de antes.

**La revisión se podía saltar**

- **Con un intermediario del entorno, la conexión no iba a la dirección revisada.** `fetch`
  usaba el agente global de Node. Si la instalación manda a Node salir por un intermediario
  (`NODE_USE_ENV_PROXY` con `HTTP_PROXY`), ese agente entrega la petición al intermediario con
  el nombre, y es el intermediario quien lo resuelve y conecta: la revisión miraba una
  dirección y la conexión iba a otra, justo lo que la tarea pide evitar. Ahora cada puerta tiene
  sus agentes y sale directo. De paso, no comparte conexiones abiertas por otro código.
- **Faltaban direcciones de metadatos en IPv6.** Solo estaba una dirección del bloque
  `fd00:ec2::/32`; en ese bloque está también la que entrega credenciales a cada contenedor
  (`fd00:ec2::23`), y por ser de una red privada pasaba con el valor por defecto. Ahora se
  bloquea el bloque entero, y se suman `fd00:42::42`, `fd00:a9fe:a9fe::1` y
  `fd00:c1::a9fe:a9fe`, que usan otras nubes.
- **Las formas retiradas de llevar una IPv4** (`::a.b.c.d` y `::ffff:0:a.b.c.d`) salían como
  públicas cuando la IPv4 lo era. Ningún sistema las usa para llegar a esa IPv4: ahora son
  reservadas. Se reconoce además ISATAP, donde la IPv4 va al final de una dirección de
  cualquier red, y `2001:2::/48` (pruebas de rendimiento) queda reservada.
- **Se entregaba el texto recibido, no la dirección revisada.** `endpoint` devolvía lo que
  escribió la persona o lo que dio el resolvedor. Si quien lee después ese texto lo entiende
  distinto, se conecta a otra parte. Ahora se entrega la dirección escrita de nuevo desde lo
  que se leyó (`formatIp`). Y una IPv4 con puntos solo se acepta al final de una IPv6
  (`1.2.3.4::` se leía como dirección).

**Fallas que no cortaban o salían mal**

- **Un nombre que no se resuelve dejaba esperando** (lo marcó el revisor automático): la
  pregunta por el nombre no tenía plazo ni miraba la cancelación. Ahora entra en el mismo plazo
  que la petición y se corta al cancelar. Es un error de clase `timeout`.
- **Varias fallas de red salían como falla del conector**, o sea como error interno sin
  detalle: red inalcanzable, sin IPv6, una conexión segura pedida a un puerto que no la habla,
  una respuesta que no es HTTP, un estado fuera de rango. Ahora son errores de la fuente de
  clase `unavailable`, y nombran solo el servidor. El error de una respuesta ilegible trae
  pegados los bytes que mandó el servidor: no se guarda como causa.
- Al quitar el cuerpo en una redirección se van también las otras cabeceras que lo describen.

**Propuestas de la revisión** (no estaban pedidas, van por defecto): bloquear entero
`fd00:ec2::/32` y las tres direcciones nuevas; tratar como reservadas las formas retiradas;
reconocer ISATAP; que los conectores no salgan por el intermediario del entorno; la regla 5 de
`check-deps` ve también una llamada suelta (`fetch(url).then(...)`, `void fetch(url)`).

**Lo que se revisó y quedó igual**: que no se escribe ninguna dirección entera (la puerta no
escribe en el registro; el arranque anota solo `allow`, `deny` o `list`; los errores nombran el
servidor y, en la causa, a lo más la dirección numérica y el puerto, nunca la ruta ni los
parámetros); las reglas de las redirecciones; el certificado comprobado contra el nombre
escrito (ahora con prueba); el ajuste y su lectura al arrancar.

**Queda abierto**

- La lista de metadatos sigue siendo una lista: ver "Lo que cuesta".
- Con `allow`, esta máquina queda al alcance, salvo los puertos de los servicios de la
  instalación. En una plataforma que entrega credenciales por un puerto de la propia
  máquina, eso las deja a la vista de quien administra conexiones: ese puerto se declara en
  `CONNECTOR_INSTALLATION_SERVICES`. La guía recomienda `deny` o una lista cuando la usan personas
  que no deberían ver la red.
- Una traducción NAT64 con prefijo propio de la red (no el conocido) no se reconoce: ahí una
  IPv6 pública podría llevar a una IPv4 interna.
- No hay plazo para la descarga entera de una respuesta, solo para el silencio; quien llama
  pone el suyo con su señal.

## Los servicios de la propia instalación (2026-11-23)

La regla 3 del plan (el registro interno) dice ahora: las redes privadas vienen abiertas,
pero los servicios de la propia instalación se bloquean siempre. El detalle está en el ADR 0121;
aquí, lo que cambia de este:

- **Una excepción a `allow`.** La base de la app (`DATABASE_URL`), su almacén (`S3_ENDPOINT`), su
  caché (`REDIS_URL`), la app (`APP_URL` y el `PORT` en que escucha) y lo que la instalación
  declara en `CONNECTOR_INSTALLATION_SERVICES` (en el compose, `app,proxy`) no se alcanzan desde
  una conexión, con ningún valor de `CONNECTOR_PRIVATE_NETWORKS`. Lo que se bloquea siempre sigue
  primero; después van los servicios de la instalación; después, los rangos bloqueados y las redes
  privadas.
- **La salida, `CONNECTOR_INSTALLATION_ALLOW`** (`database`, `files`, `cache`, `app`), para quien
  tiene sus datos a propósito en el mismo servidor que la app. Nunca abre el puerto de la app ni lo
  declarado.
- **Cómo se compara (decisión del equipo).** Un destino con alguna dirección privada o de esta
  máquina se compara por dirección resuelta y puerto, y esta máquina es un solo destino. Uno con
  todas sus direcciones públicas se compara por nombre (en una sola forma) y puerto, más las IP
  escritas en la configuración: en una dirección pública caben muchos sitios. La revisión sumó que por nombre se compara siempre, también el destino privado: así el nombre de un
  servicio se rechaza aunque el DNS le conteste otra dirección a la lista.
- **Lo que se supone.** Una IP de una base pública dedicada que solo acepta a la app sí se
  alcanza, si la conexión la escribe en lugar del nombre. Necesita su clave, y otro cambio limitará
  los intentos. Quien quiera cerrarla escribe esa IP en `CONNECTOR_INSTALLATION_SERVICES`.
- **Un nombre de la lista que no resuelve** rechaza el intento (`unavailable`) diciendo de qué
  variable sale; cuál es, lo dice solo el registro: no se adivina.
