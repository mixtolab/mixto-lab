# 0131. Redis sin cifrar solo donde se declara

Fecha: 2026-11-24. Estado: en main, sin revisar. Arreglo (N2, de mantenimiento), que
sale del grave 1 de la frontera F1-5 (el registro interno, sección 2) y cierra el
punto SC-07 que el [ADR 0120](0120-tls-en-las-conexiones-de-la-instalacion.md) dejó abierto para
Redis. No toca ninguna ruta de `docs/plantillas/rutas-sensibles.md`. Lo marcado como propuesta no
estaba pedido.

## Qué pasaba

El ADR 0120 dijo que `PLAINTEXT_NETWORKS` es lo único que decide qué viaja sin cifrar, y lo aplicó al
almacén S3 y a la base serverless. `REDIS_URL` quedó fuera: `config.ts` solo validaba su forma, así que
una instalación con `CACHE_DRIVER=redis` y `redis://:clave@redis.otra-maquina.ejemplo.test:6379`
arrancaba sin avisar, en modo servidor y en serverless. La clave de Redis y los resultados guardados
de las consultas viajaban en claro. Con `S3_ENDPOINT=http://…` en el mismo entorno, en cambio, la app
se negaba a arrancar.

## Decisión

1. **`REDIS_URL` pasa por la misma regla que el almacén.** Con `CACHE_DRIVER=redis`, una dirección
   `redis://` hacia un servidor que no es esta máquina (`localhost`, `127.0.0.1`, `::1`) ni está
   cubierto por `PLAINTEXT_NETWORKS` detiene el arranque con un `config_invalid`:
   `REDIS_URL uses redis:// to <servidor>, which is not this machine or a server in PLAINTEXT_NETWORKS:
   use rediss://, or add the server to PLAINTEXT_NETWORKS`. Vale igual en modo servidor y en modo
   serverless. `rediss://` no cambia. Se decide por el texto de la dirección con `allowsPlaintext`
   (`plaintext-hosts.ts`); no se resuelve ningún nombre.
2. **El mensaje nombra el servidor, nunca la dirección ni la clave ni el usuario.**
3. **Solo con `CACHE_DRIVER=redis`.** Con otra caché la dirección no se usa y nada viaja; no se
   detiene un arranque por una variable que nadie lee. (La forma de `REDIS_URL` sí se valida siempre,
   como antes.)
4. **El Redis del compose se declara, no se adivina.** El compose pasa `PLAINTEXT_NETWORKS` a la app
   (`${PLAINTEXT_NETWORKS:-}`, vacío de fábrica) y la guía (`docs/despliegue/servidor.md`) pide
   escribir `PLAINTEXT_NETWORKS=redis` junto a `REDIS_URL`. Si alguien lo olvida, la app no arranca y
   el mensaje de arriba dice qué hacer. Se descartó que el compose lo ponga solo: la declaración dejaría
   de ser de quien instala, y un `REDIS_URL` hacia otra máquina escrito con el nombre `redis` pasaría
   sin que nadie lo decidiera. No se toca `install.sh` (es de otro cambio).
5. **Quien ya usa el perfil `redis` y actualiza** suma `PLAINTEXT_NETWORKS=redis` a su `.env` antes de
   volver a correr `./install.sh`. Sin eso la versión nueva no arranca y lo dice; no se pierde ni se
   corrompe nada (es una caché).

## Qué se supone

- Que `PLAINTEXT_NETWORKS` está bien escrito: es lo que ya se supone del almacén. Una lista mal
  escrita se nombra en la validación general.
- Que declarar un nombre (`redis`) declara también sus subdominios, como en el almacén. Si falla la
  suposición (un nombre declarado que apunta a otra máquina de la red), la conexión viaja en claro
  hacia donde la instalación dijo que podía: es lo declarado, no un accidente.
- Que el adaptador de la caché (`packages/platform/src/cache/redis.ts`) recibe una configuración que
  ya pasó por `loadConfig`. No repite la regla: `core` es la única puerta de la configuración.

## Qué se probó

- `packages/core/src/config-redis-plaintext.test.ts`: la reproducción del issue en los dos modos
  (roja con el código de antes, 8 de 17 pruebas); `redis://` hacia la propia máquina, hacia un nombre
  y un rango declarados; que declarar una red no abre otra (borde de etiqueta, IP contra nombre);
  `rediss://` a cualquier lado; que el mensaje no traiga la clave, el usuario ni la dirección; y que
  con otra caché no detenga.
- `apps/web/src/instrumentation-node.test.ts`: el arranque real se niega, en los dos modos, y no
  escribe la clave. `apps/web/src/deploy-config.test.ts`: con lo que dice la guía el Redis del compose
  arranca, sin eso se detiene con el mensaje, y la guía contiene la línea.
- Las pruebas que ya fijaban un `redis://` hacia otra máquina ahora lo declaran (`config.test.ts`,
  `connector-installation.test.ts`, `instrumentation-node.test.ts`, `deploy-config.test.ts`).

## Para las tareas que siguen

- Todo `REDIS_URL` nuevo (un ejemplo, un compose, un recorrido) con `redis://` hacia otra máquina
  lleva su `PLAINTEXT_NETWORKS`, o usa `rediss://`.
- Si el compose pasa a más de una máquina, el Redis deja de estar en la red interna: pasa a `rediss://`
  y `PLAINTEXT_NETWORKS` no lo cubre.
- `docs/instalacion.md` ([Caching in Redis](../instalacion.md#caching-in-redis-optional) y
  [How each connection travels](../instalacion.md#how-each-connection-travels)) dice lo mismo que esta
  decisión; su texto va en el PR porque otro cambio lo tenía abierto.
