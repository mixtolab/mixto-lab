# 0096. Contraseñas comunes y costo del hash

Fecha: 2026-11-21. Estado: aceptada, revisada (ver "Cambios de la revisión", al final); un punto reemplazado por el ADR 0207. Arreglo (nivel N4), que viene del
recorrido de seguridad (`SA-04` en el registro interno). Cambia un punto del
[ADR 0007](0007-autenticacion.md) (cómo se guarda la contraseña) y uno del
[ADR 0020](0020-recuperacion-de-contrasena.md) (la regla de la contraseña nueva). Toca
`apps/web/src/server/auth/`, que es ruta sensible. Lo marcado como propuesta no estaba pedido.

## Contexto

Hasta ahora la contraseña nueva solo tenía que medir de 12 a 128 caracteres: `password123456` o
`mixto12345678` entraban sin problema. Y la librería la transformaba con scrypt N = 16384, r = 16,
p = 1, por debajo de lo que pide OWASP, sin guardar esos parámetros junto al resultado. Así, el día
que se subiera el costo no habría manera de saber con qué se hizo cada hash.

La contraseña se pone por cuatro caminos: el primer arranque, la invitación, la pantalla de cuenta
y el enlace para restablecerla. La consola no es un camino aparte, porque arma un enlace que se usa
en la misma pantalla de restablecer. Las rutas propias de la librería no se publican
([ADR 0007](0007-autenticacion.md)); la app solo llama a `getSession`, `signInEmail` y `signOut`, así
que no hay otro camino que ponga una contraseña.

## Decisión

### La lista de las comunes

- **Fuente.** `Passwords/Common-Credentials/xato-net-10-million-passwords-1000000.txt` de
  SecLists (Daniel Miessler), fijada en el commit `64e7d0b910015fa4e8dffa9fed7aba7d73e4673d` y
  en el SHA-256 `424a3e03a17df0a2bc2b3ca749d81b04e79d59cb7aeec8876a5a3f308d0caf51`. SecLists usa la
  licencia MIT; su aviso va completo en la cabecera del archivo generado. Los datos salen de los
  diez millones de contraseñas que Mark Burnett publicó en 2015 y dejó en el dominio público ("I am
  releasing to the public domain", en su artículo de entonces). La lista está ordenada de la más
  usada a la menos usada.
- **Dos listas de 10.000 cada una**, en `apps/web/src/server/auth/common-passwords.ts`:
  - `WHOLE` tiene las 10.000 más usadas que miden de 12 a 128 y se rechazan tal cual.
    ASVS (`V6.2.4`) pide por lo menos las 3.000 más usadas.
  - `CORE` tiene las 10.000 más usadas de cualquier largo que empiezan y terminan en letra. Se
    rechaza una contraseña cuyo centro, sin los números y símbolos de las puntas, sea una de
    ellas: `Password123456!`, `2026superman!!`, `!!iloveyou2026`. Es una propuesta: el plan pedía
    "las comunes", pero `password123456`, el ejemplo del recorrido, no está en la fuente.
- **Se guardan huellas, no texto.** Cada entrada lleva los primeros 64 bits, en hex, del SHA-256
  de la contraseña escrita en su forma de comparar. La fuente trae marcas, nombres de otros y
  groserías que no pueden ir escritas en el repo (`check:agnostic` las detectaría, y con razón).
  Con 64 bits y 20.000 entradas, la chance de que una contraseña cualquiera choque con una huella
  es de una en 10¹⁵. Ese choque solo haría que se pida otra contraseña.
- **La forma de comparar** pasa a NFKD, quita las marcas (las tildes) y pasa todo a minúscula, así
  que `Contraseña` y `contrasena` cuentan como lo mismo. La usan por igual el generador y la app,
  porque los dos llaman a `comparisonKey` en `password-words.ts`.
- **Cómo se arma.** `generate-common-passwords.ts` se corre a mano con la fuente bajada aparte
  (las instrucciones están en su cabecera). Si el SHA-256 no coincide, no escribe nada, y con la
  misma fuente el resultado sale igual byte por byte. La lista viaja con la app y no se consulta
  nada en internet. Ocupa unos 320 kB de código. El conjunto se arma la primera vez que se valida
  una contraseña y queda en memoria: unos 3 MB y 30 ms, medidos.

### Las palabras de la instalación

Propuesta: el issue pedía mirar si convenía. Junto a la lista se revisan las palabras propias:

- el correo entero, lo que va antes de la @ y cada una de sus partes;
- el dominio del correo sin su final (`empresa` de `empresa.com`) y sus partes;
- el nombre de la persona y cada una de sus partes;
- el nombre del producto (`mixto`).

Se borran de la contraseña, primero las más largas, y se rechaza si lo que queda mide menos de 12
o es común. Así `LuciaFerrada-1985` o `mixto12345678` no pasan, pero `lucía camina al cerro cada
domingo` sí.

Las palabras de menos de 4 letras no cuentan, y tampoco el final del dominio (`com`, `org`, `cl`).
Como se borran también de dentro de otras palabras, con 3 letras "ana" salía de "mañana" y "com"
de "como", y frases propias como `como comer compota` o `mañana anaranjada` se rechazaban.
El final del dominio es de todos, no de la persona.

Se revisa en los cuatro caminos. Cuando se restablece la contraseña, el nombre y el correo salen
de la persona dueña del enlace.

Los nombres de los espacios y el dominio de la instalación no se revisan por ahora: son datos de
configuración, cambian, y una persona puede estar en varios espacios. Queda abierto.

### El mensaje

Cada motivo tiene su clave en `forms.errors`: `passwordShort`, `tooLong`, `passwordCommon` y
`passwordContext`, en es y en en. Las acciones lo traducen con `passwordErrorKey`. Van en
`forms.errors` y no en un bloque nuevo porque `Field` lee de ahí las claves planas, igual que
`passwordShort`.

### El algoritmo y su costo

- **scrypt con N = 2¹⁷ (131072), r = 8, p = 1**, el mínimo que hoy da OWASP para scrypt. Usa una sal
  de 16 bytes al azar, da un resultado de 32 bytes, compara con `timingSafeEqual` y aplica NFKC
  igual que antes.
- **Por qué no Argon2id.** OWASP lo pone primero, pero Node trae `crypto.argon2` recién desde la
  24.7. La imagen usa 24.22.3, que sí lo tiene, pero `engines` acepta desde la 24.0. Usarlo
  obligaría a subir ese mínimo o a sumar una dependencia nativa, y las dos cosas son decisiones
  aparte. scrypt viene en `node:crypto` desde siempre, y OWASP lo acepta con este costo. El formato
  que sigue permite pasar a Argon2id más adelante sin migrar.
- **El costo se paga en cada intento.** Cada intento pide 128 MiB y unos 300 a 400 ms de un
  núcleo, también los de quien ataca. Medido en el Mac de desarrollo con carga 51: 378 ms para
  hacer un hash y 309 ms para comparar. Desde la revisión hay 2 turnos por proceso
  (`PASSWORD_TURNS`): no hay más de 2 a la vez (256 MiB) y el resto espera en fila, en el orden en
  que llegó. La talla chica, de 2 GB (`docs/metas-de-tamano.md`), los aguanta.

### Cómo se guardan los parámetros

- **Formato PHC**, en el mismo campo `account.password`:
  `$scrypt$ln=17,r=8,p=1$<sal>$<resultado>`, con base64 sin relleno. Ese prefijo hace de versión
  del esquema del dato. Al comparar, los parámetros se leen de lo guardado, no de la constante,
  así que subir el costo más adelante no obliga a migrar nada.
- **El formato de antes** (`<sal hex 32>:<resultado hex 128>`) se sigue leyendo con sus parámetros
  fijos (N = 16384, r = 16, p = 1, 64 bytes, la sal como texto). Hay vectores escritos tal cual y
  uno recién hecho por la librería que lo prueban.
- **La conversión es el rehash al entrar.** `needsRehash` da verdadero para todo lo que no tenga
  el formato y el costo de hoy. Después de una entrada buena, `signIn` transforma de nuevo con el
  costo de hoy y guarda con un UPDATE que solo escribe si lo guardado sigue siendo el texto que se
  comprobó. Si en ese momento hay otra cosa, como un cambio de contraseña o el rehash de otra
  entrada, no pisa nada. Si el rehash falla, queda `auth.password_rehash_failed` en el registro y
  la persona entra igual; se vuelve a intentar la próxima vez. No hay migración: ningún hash viejo
  deja de funcionar y cada uno se convierte cuando su dueño entra.
- **Parámetros con tope.** Lo guardado solo se lee con ln de 10 a 22, r de 1 a 32 y p de 1 a 16, y
  con un trabajo (N·r·p) de hasta 8 veces el de hoy, lo que da a lo más 1 GiB de memoria. Por eso
  ln = 22 con r = 32, que está dentro de los rangos y pediría 16 GiB, no se compara. Si se pasa,
  no se transforma con esos parámetros: se gasta lo de una comparación de hoy y da falso. El
  tope sube junto con `SCRYPT_COST`.

### Lo que no cambia

- **Tiempo parejo (`SA-05`).** Toda comparación hace el trabajo (N·r·p) de una de hoy, sea lo que
  sea lo guardado. Después de comparar, lo que le faltó a lo guardado se completa con otra
  transformación, que se descarta: con el N y el p de hoy y un r más chico. El formato viejo hace
  la cuarta parte, así que se completa con r = 6 de 8; un formato de hoy guardado con menos costo,
  con lo que le falte. Lo que no es un hash gasta una transformación de hoy y da falso. La librería
  ya transformaba la contraseña cuando el correo no existía o la cuenta no tenía contraseña, y
  ahora lo hace con el mismo transformador. Así, el tiempo de una respuesta no dice si la cuenta
  existe ni qué formato tiene guardado.
  - Las dos transformaciones van una tras otra, no a la vez, y dentro de un mismo turno
    (`createTurns` en `password-hash.ts`). Cada transformación o comparación toma un turno y lo
    tiene hasta terminar; hay 2 por proceso y las demás esperan en fila. Así cada comparación
    ocupa un solo hilo, suma el mismo trabajo, y ninguna otra se le mete entre los dos pasos (ver
    "Cambios de la revisión").
  - Queda una diferencia de 3 a 6 ms sobre unos 200 (del 1,5 al 3 %): lo que cuesta arrancar la
    segunda transformación. Con otro formato guardado no hay cómo hacerlo en una sola. Se suma por
    cada comparación que pasa por un turno: con las 10 a la vez que deja el límite por correo, la
    última vuelve a los 1.035 ms contra un hash de hoy, 1.042 ms contra uno viejo y 1.051 ms contra
    uno con ln = 15.
  - El r se redondea hacia arriba: nunca se hace menos trabajo que hoy. Si la diferencia no cae
    justa, se hace hasta un octavo de más.
  - scrypt solo acepta N menor que 2^(16·r). Si falta tan poco que el r sale en 1 y el N de hoy no
    cabe, el relleno baja N a la mitad y dobla r, que es el mismo trabajo: nunca lanza por sus
    parámetros.
  - Lo guardado con más trabajo que el de hoy (hasta el tope de 8 veces) tarda más y no se iguala:
    solo lo deja una versión con más costo, y se rehace al entrar.
- **Las carreras.** Si la contraseña guardada cambió entre el antes y el después de entrar, `signIn`
  la vuelve a comprobar contra lo de ahora. Si ya no entra, borra la sesión recién hecha y responde
  como una contraseña errónea. En la pantalla de cuenta, si lo guardado cambió por el rehash de la
  misma contraseña, el cambio se reintenta (hasta 3 veces); si cambió de verdad, sigue
  respondiendo `changed_meanwhile`. Cada caso tiene su prueba en `password-storage.test.ts`, con
  candados de fila y sin plazos.

### Las pruebas

`password-hash.test.ts`, `password-rules.test.ts` y `password-storage.test.ts` usan el costo real.
`auth.test.ts`, `account.test.ts` y `oidc.test.ts` hacen decenas de entradas seguidas para contar
intentos y cruzar sesiones, así que reemplazan `./password-hash` por el mismo código con N = 2¹⁰
(`testing/cheap-password-hash.ts`). Con el costo real en todas, las pruebas de `src/server/auth`
pasaban de 17,6 s a 70 s, y la más lenta tardaba 8,85 s contra un plazo de 30 s: poco margen para
una máquina cargada. Ningún plazo cambió. Desde la revisión, `sign-in-cost.test.ts` también usa el
costo chico: cuenta por dónde pasa cada entrada, no cuánto trabajo hace.

## Lo que supone, y qué pasa si falla

- **Supone que no se vuelve a una versión anterior sin su respaldo.** Una versión anterior no lee
  el formato nuevo. Si se cambia solo el código, quien ya entró con la versión nueva no puede
  entrar con la anterior. No se pierde nada: el hash sigue en la base y la versión nueva lo vuelve
  a leer. Para eso existe el enlace de restablecer por consola. Es lo mismo que pide el
  [ADR 0019](0019-restauracion.md): volver es restaurar el respaldo de antes de
  actualizar.
- **Supone que la máquina tiene memoria para 2 intentos a la vez** (256 MiB; eran 4 y 512 MiB
  antes de la revisión). Si no la tiene,
  pueden pasar dos cosas: `scrypt` falla y esa entrada responde error, o el sistema detiene el
  proceso y el contenedor lo vuelve a arrancar. En los dos casos no queda nada escrito a medias,
  porque el hash se calcula antes de abrir la transacción y el rehash escribe en un solo UPDATE.
  El `maxmem` va explícito para que Node no corte un intento antes de tiempo, porque su tope de
  fábrica es 32 MiB.
- **Supone que la fuente no cambia en su commit.** Si cambia, el generador se niega a escribir.
- **Supone que libuv tiene por lo menos 2 hilos** (trae 4 de fábrica, y nada en el repo ni en la
  imagen cambia `UV_THREADPOOL_SIZE`). Con un solo hilo, los dos turnos se lo reparten y el
  segundo paso de una comparación espera a la otra: medido, 396 ms contra 198 ms. Ahí el tiempo
  vuelve a decir qué había guardado. No se pierde nada, y la entrada sigue funcionando.

## Lo que cuesta

- Entrar tarda unos 300 a 400 ms, y cada intento ocupa 128 MiB por un momento.
- Con 2 turnos, el proceso transforma o compara unas 10 contraseñas por segundo (120 a la vez
  tardan 12 s; con los 4 hilos tardaban 6,4 s). Las que esperan no ocupan hilos ni memoria.
- Una frase corta que lleve dentro de otra palabra un nombre de 4 letras o más puede rechazarse
  (`demora morada` para alguien de apellido Mora). El mensaje lo dice, y basta con sumar palabras.
- La primera validación de una contraseña en cada proceso arma el conjunto (unos 30 ms).
- Las pruebas que usan el costo real tardan más. Los números, con la carga de la máquina, están en
  la bitácora.

## Queda abierto

- Los nombres de los espacios y el dominio de la instalación como palabras de la instalación.
- Revisar contra filtraciones en línea (`V6.2.12`, por ejemplo con k-anonimato). Pide salir a
  internet, así que es una decisión del equipo.
- Una regla para los caracteres repetidos o las secuencias (`aaaaaaaaaaaa`): hoy pasan si no están
  en la lista.
- Pasar a Argon2id cuando `crypto.argon2` sea estable en la versión de Node que pide el repo. El
  rehash ya lo permite.
- El aviso de la licencia MIT en la imagen, con el resto de los avisos.

## Para las tareas que siguen

- La contraseña se transforma y se compara solo con `password-hash.ts`, nunca con
  `better-auth/crypto`. Las pruebas que cuentan intentos ponen el costo chico con el `vi.mock` de
  `testing/cheap-password-hash.ts`, y todo lo demás usa el costo real. (Reemplazado por el [ADR 0207](0207-las-pruebas-gastan-la-cpu-que-necesita-lo-que-prueban.md): el costo real va solo en los archivos que lo miran.)
- Un camino nuevo que ponga una contraseña llama a `assertPasswordAllowed(password, { email, name })`
  y muestra el motivo con `passwordErrorKey`.
- Para subir el costo basta cambiar `SCRYPT_COST`: lo viejo entra, se completa hasta el trabajo de
  hoy al comparar y se rehace solo. Para cambiar de algoritmo hay que sumar su formato PHC en
  `verifyPassword` y en `needsRehash`, con la prueba de que lo de antes sigue entrando y la de que
  comparar lo de antes hace el trabajo de hoy (`password-hash.test.ts`, "toda comparación hace el
  trabajo de una de hoy").
- Para cambiar la lista se corre el generador con la fuente nueva fijada en `SOURCE` (commit y
  SHA-256), y el cambio se anota aquí.

## Cambios de la revisión

Revisión propia (2026-11-22), en otra sesión y desde cero. Se leyó el diff entero, se
buscaron todos los caminos que escriben una contraseña, se rompió a propósito cada pieza (21
cambios, uno por vez) y se midió con el costo real. Salió un grave, de mantenimiento, y se arregló
con sus pruebas. Lo demás se sostiene; los menores van al issue de la revisión.

Las cifras son del Mac de desarrollo (12 núcleos, carga de 3 a 6), con `hashPassword` y
`verifyPassword` de verdad, intercalando las formas y dentro del turno del control local. "Sonda"
es una sola comparación contra lo guardado que se diga.

**1. El tiempo parejo era un parche (`SA-05`)**

El PR decía que comparar un hash viejo cuesta lo mismo que uno de hoy, y que para subir el costo
basta cambiar la constante. Tres cosas no se sostenían:

- **El relleno del formato viejo iba a la vez que la comparación**: 1,25 veces el trabajo, en dos
  hilos. Tardaba lo mismo solo con un hilo libre, que es lo que CLAUDE.md llama parche (funciona si
  dos cosas no pasan a la vez).
  - Con los 4 hilos libres, 191 ms las dos.
  - Con un solo hilo (`UV_THREADPOOL_SIZE=1`), 237 ms la vieja contra 192 ms la de hoy.
  - 120 comparaciones a la vez: 8,3 s contra hashes viejos y 6,4 s contra los de hoy. Quien mide
    llena los hilos con su propia ráfaga, y la diferencia le dice qué correos tienen una cuenta que
    todavía no se rehízo.
- **Un formato de hoy con menos costo no se rellenaba.** Es lo que queda guardado el día que suba
  `SCRYPT_COST`, hasta que cada persona entre. Con ln = 15 la sonda tardaba 47 ms contra 191 ms de
  un correo que no existe.
- **Nada probaba el costo del correo que no existe.** Sin `hash: hashPassword` en `auth.ts`, la
  librería transforma con su costo de fábrica (la cuarta parte), y todas las pruebas seguían en
  verde.

**El primer arreglo de la revisión tampoco servía, y se descartó.** Poner el relleno a
continuación, por la diferencia, igualaba el trabajo y el hilo. Pero el segundo paso se pedía
recién al terminar el primero, y quedaba detrás de todo lo que hubiera llegado entretanto. Con una
sonda y 100 comparaciones lanzadas justo después, la sonda contra un hash viejo volvía a los 5,2 s
y la de hoy a los 203 ms: se distinguía con un solo intento, peor que antes. Era el mismo defecto
al revés: funcionaba si nadie se metía entre los dos pasos.

**El arreglo que quedó** (`password-hash.ts`):

- `fill` completa después de comparar, con una transformación por la diferencia.
- `createTurns` da turnos en fila: cada `hashPassword` o `verifyPassword` toma uno y lo tiene hasta
  terminar, también entre sus dos pasos. Hay `PASSWORD_TURNS` = 2 por proceso (propuesta), guardados
  en `globalThis` como la base y la sesión. Quien termina le entrega el turno al primero de la
  fila, también si falló.
- Con 2 turnos sobre 4 hilos, el segundo paso encuentra su hilo libre, y quedan 2 hilos para lo
  demás.

| Qué se mide                                    | Antes                        | Ahora                             |
| ---------------------------------------------- | ---------------------------- | --------------------------------- |
| Sonda de hoy / vieja / ln = 15, 4 hilos        | 191 / 191 / 47 ms            | 198 / 201 / 202 ms                |
| Lo mismo con un solo hilo                      | 192 / 237 / 47 ms            | 198 / 200 / 201 ms                |
| Sonda y 100 comparaciones detrás               | 203 / 203 / 51 ms            | 200 / 203 / 206 ms                |
| 120 comparaciones a la vez, de hoy / viejas    | 6,4 s / 8,3 s                | 12,1 s / 12,2 s                   |
| Espera de leer un archivo y resolver un nombre | 6,3 s (hasta vaciar la fila) | 0 ms de mediana, 9 ms como máximo |
| Pico de memoria del proceso en esa ráfaga      | 555 MiB / 620 MiB            | 281 MiB / 345 MiB                 |

Lo que cuesta: el proceso compara la mitad por segundo (2 turnos y no 4 hilos). Lo que queda: de 3
a 6 ms de diferencia entre una comparación de un paso y una de dos (de 7 a 16 ms sobre 1.040 en la
última de 10 a la vez), y el caso de un solo hilo de libuv, que está en "Lo que supone".

Las pruebas no miran el reloj. Cuentan el trabajo de cada transformación y cuántas hubo en curso, y
para el orden usan un transformador que la prueba destraba a mano:

- `password-hash.test.ts`, "toda comparación hace el trabajo de una de hoy": el viejo suma el
  trabajo de hoy en dos pasos seguidos; un formato de hoy con menos costo también; toda forma de lo
  guardado, entre o no entre, hace el mismo trabajo, de a una, y no responde con un paso en curso;
  el de hoy no transforma de más; uno con más costo entra sin relleno; y con 7 de 8 hecho, el
  relleno usa N = 2^16 y r = 2, porque scrypt no acepta N = 2^17 con r = 1.
- `password-hash.test.ts`, "los turnos": nada se mete entre los dos pasos de una comparación; no
  corren más de 2 a la vez, sean hashes o comparaciones; la fila es por orden de llegada; el turno
  se entrega aunque la transformación falle.
- La prueba "comparar uno viejo cuesta lo de uno de hoy" cambió: antes pedía que hubiera una
  transformación vieja y una de hoy, en cualquier orden. Ahora pide las dos en orden, con el r
  justo, que sumen el trabajo de hoy, que no corran a la vez y que no quede ninguna en curso al
  responder. Es más estricta.
- `sign-in-cost.test.ts` (nuevo): una entrada que falla pasa una vez por el transformador de Mixto Lab,
  con un correo que no existe, con una cuenta sin contraseña y con una contraseña errada.
- Los dos bloques nuevos llevan el plazo de 30 s de los demás del archivo. La prueba más lenta
  tarda 2,5 s sola y de 2,5 a 2,8 s con 14 procesos ocupando la CPU (carga de 15 a 24 con 12
  núcleos), en tres corridas.
- Cada una se comprobó rompiendo lo que cuida: con el código del PR fallan 8 de `password-hash` y,
  sin `hash: hashPassword`, 2 de `sign-in-cost`. Siete roturas de los turnos y del relleno (sin
  turnos, sin entregar al fallar, fila al revés, relleno sin esperar, turno suelto entre los pasos,
  4 turnos, relleno a la vez) dan rojo las siete.

**Lo que se comprobó y se sostiene**

- **Los caminos.** Escriben una contraseña `createUserWithPassword` (primer arranque e
  invitación), `changeOwnPassword`, `completePasswordReset` y el rehash de `signIn`; los tres
  primeros pasan por la regla, y todos por `password-hash.ts`. La consola solo arma el enlace. No
  hay rutas de la librería publicadas ni otro guion que cree cuentas. Las cuatro pantallas pintan
  el error con el mismo `Field`.
- **El rehash.** Rompiendo de a uno el UPDATE condicionado, `stillValid`, el reintento de la
  cuenta, el `catch` y el aviso, las pruebas dan rojo. El registro quita los valores de la
  consulta (`packages/core/src/log.ts`), así que el aviso no lleva ningún hash.
- **El formato.** El prefijo `$scrypt$` con sus parámetros hace de versión del dato: no hace falta
  otro campo. La regla de la versión de esquema es de los documentos guardados (ADR 0005), y el
  hash no es uno.
- **La lista.** Con la fuente bajada de su commit, el SHA-256 coincide y el generador da el mismo
  archivo byte por byte. El aviso copiado es igual al `LICENSE` de ese commit. `CORE` no tiene
  entradas de una ni de dos letras, así que no rechaza contraseñas largas hechas casi solo de
  números.
- **Las pruebas con costo chico.** `auth.test.ts`, `account.test.ts` y `oidc.test.ts` solo suman
  el `vi.mock`; ninguna aserción cambió. Con el costo real en todas, la carpeta tarda 71 s y la
  más lenta 8,9 s, como dice el PR.
- **De los 21 cambios hechos a propósito sobre el PR, 18 dan rojo.** Los otros tres: el del correo
  que no existe (ahora con prueba), los rangos de los parámetros (menor, abajo) y una comprobación
  repetida en `completePasswordReset`, que no cambia nada.

**Lo que queda dicho, sin arreglar aquí** (menores, al issue de la revisión)

- La fila de los turnos no tiene largo máximo. Con muchas entradas a la vez, las de verdad esperan
  detrás (120 delante son 12 s), y sin `CLIENT_IP_HEADER` no hay límite por dirección que las
  frene. Ya pasaba antes, con la fila de libuv. Propuesta: rechazar con "demasiados intentos"
  cuando la fila pasa de un largo.
- Parámetros que pasan los rangos y scrypt rechaza (r = 1 con ln de 16 o más): `verifyPassword`
  lanza en vez de dar falso. Falla cerrado, pero su comentario dice que nunca lanza.
- Los rangos de `LIMITS` no tienen prueba propia: quitarlos deja todo en verde, porque el tope de
  trabajo corta antes.
- El tope de 1 GiB es por intento: 2 a la vez contra hashes con ese costo serían 2 GiB. Solo se
  llega escribiendo en la base.
- `needsRehash` también rehace lo guardado con más costo que el de hoy: si se vuelve a una versión
  con menos costo, baja el de quien entre.
- La lista es de contraseñas en inglés: `contraseña12345`, `bienvenido2026` y `cambiame123456`
  pasan.
- La lista copiada no aparece en la lista de componentes ni en `check:supply`, que salen de
  `pnpm-lock.yaml`: otro cambio tiene que nombrarla, o el aviso MIT no llega a la imagen.
- El PR dice "los 14 archivos de prueba que ya había en `src/server/auth` (252 pruebas)". Había 7,
  con 188 pruebas; con los 3 nuevos, 10 y 225. Los tiempos de 28 s y 70 s sí se reproducen (28,9 s
  y 71 s); los 17,6 s de antes del cambio no se volvieron a correr.
- En el primer arranque y la invitación el hash corre dentro de la transacción (`setup.ts`,
  `invitations.ts`): la conexión y el candado quedan tomados unos 200 ms más lo que espere su
  turno. Ya era así, con menos costo.

**Para el equipo**

- **Los 2 turnos.** Es un número de partida: menos memoria (256 MiB y no 512) y hilos libres para
  el resto, a cambio de unas 10 entradas por segundo por proceso y no 20. Con 3 turnos queda un
  hilo libre; con 4, ninguno.
- **La lista copiada.** Es el primer material de otro proyecto copiado dentro del repo, y no como
  dependencia. Son datos de dominio público juntados por un proyecto con licencia MIT, guardados
  como huellas. No es código, diseño, textos ni nombres de otro producto, que es lo que cuida la
  regla de escribir Mixto Lab de cero. Pero escapa a los controles de licencias, que miran solo las
  dependencias. Con el aviso en la cabecera del archivo y otro cambio nombrando la lista, basta
  mientras la imagen no se entregue a nadie. Si vale así o se prefiere otra fuente, lo decide el equipo.
