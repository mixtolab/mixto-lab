# 0235. Los recorridos toman puertos libres

Fecha: 2026-12-27. Estado: en PR.

## Contexto

Los recorridos de punta a punta levantaban sus servidores en puertos escritos (`3100` a `3107`,
`3125` a `3127`). Dos corridas a la vez, o un servidor que quedaba de una corrida cortada, hacían
fallar la otra.

## Decisión

- Ningún puerto está escrito. `e2e/puertos.ts` toma uno libre para cada servidor cuando parte la
  corrida: el proceso de Playwright, el primero en leer `env.ts`, los deja en `FLOWS_PUERTOS` y
  sus hijos usan los mismos.
- Cada puerto se retiene teniendo abierto el socket UDP del mismo número hasta que el proceso
  muere. Dos corridas no pueden tener el mismo, tampoco entre elegirlo y usarlo (los de correo,
  proveedor e imágenes los abre un recorrido minutos después). El sistema lo suelta solo: no hay
  archivos de candado que queden.
- Antes de darlo se prueba que nadie escuche en él, en `127.0.0.1`, `::1` y en todas las
  direcciones.
- Salen del rango 20000 a 29999, que el sistema no reparte solo (ni en Linux ni en macOS), y el
  navegador no bloquea.
- La app que lanzan los recorridos muere con quien la lanzó (un canal IPC), y `serve.ts` sale si
  Playwright muere sin avisar (se cierra su entrada). Playwright lo detiene con `SIGTERM`, para que
  borre sus carpetas temporales.
- `serve.ts` se lanza con `node --import tsx`, no con el comando `tsx`: ese pone un proceso en
  medio que lo mata si no contesta el aviso en 30 ms, y con la máquina cargada no alcanzaba a
  borrar. Por la misma regla, lo que una prueba crea lo borra ella: sus carpetas temporales, y
  los contenedores con `docker rm -f -v` (`scripts/pruebas-sin-restos.test.mjs`).
- Con puertos libres, dos corridas sobre **el mismo Postgres** ya no se frenaban por el puerto, y
  la segunda habría borrado las bases de la primera, que se llaman igual. `serve.ts` toma el turno
  de su base mientras corre (el candado de servidor que ya usa `verificar-mixto`): la segunda
  falla a los diez segundos diciendo por qué, sin tocar nada.

## Lo que se supone

- **Cada corrida a la vez tiene su Postgres**, y su Redis y su bucket si usa esos servicios. Es
  como se trabaja hoy. Si dos comparten Redis o bucket, sus datos de prueba se pueden mezclar y un
  recorrido fallar; no se toca nada fuera de las pruebas.
- **Nadie de fuera pide justo ese número** entre que se toma y que el servidor lo abre. Si pasa,
  la app no arranca (o el recorrido dice que el puerto está en uso) y se corre de nuevo.

## Descartado

- Poner puerto 0 y preguntar después: la app necesita saber su dirección (`APP_URL`) antes de
  arrancar, y la de Next no acepta el puerto 0.
- Elegir un puerto libre y soltarlo hasta usarlo: dos corridas pueden elegir el mismo.
- Un número de partida por copia del repo: sigue siendo un número que se repite.
