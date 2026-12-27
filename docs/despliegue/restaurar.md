# Restaurar un respaldo y volver a la versión anterior

F0, tarea 19. Sirve para la instalación en modo servidor ([servidor.md](servidor.md)). Lo que hay
detrás está en el [ADR 0019](../adr/0019-restauracion.md).

Para restaurar hacen falta **dos cosas que se guardan por separado**:

1. La carpeta del respaldo (`backups/mixto-<fecha>`), copiada fuera de la máquina.
2. La `MASTER_KEY` de la instalación que hizo el respaldo, guardada aparte. El respaldo no la
   trae: sin ella, la base se recupera pero los secretos guardados no abren.

## En una máquina nueva

Por ejemplo, porque la máquina anterior se perdió.

1. Deja el repositorio en la máquina nueva, en la **misma versión** que hizo el respaldo o una
   más nueva (la versión está en `manifest.json`, campo `mixtoVersion`).
2. Instala con la llave guardada:

   ```
   cd deploy/server
   MASTER_KEY='k1:…la llave guardada…' ./install.sh bi.ejemplo.test
   ```

   Los demás secretos (`AUTH_SECRET`, `TICK_SECRET`, la clave de la base) salen nuevos: no hace
   falta recuperarlos. Quien tenía la sesión abierta tendrá que volver a entrar. La llave
   escrita así queda en el historial de la terminal: bórralo después, o guarda antes la llave
   en una variable sin escribirla en la línea (`read -r MASTER_KEY; export MASTER_KEY`).
3. Copia la carpeta del respaldo a la máquina y restaura:

   ```
   ./restore.sh /ruta/a/mixto-20261118T030000Z
   ```

4. Entra con tu correo y contraseña de siempre. **No** pases por `/setup`: si ya creaste un
   propietario en la instalación nueva, restaura con `--replace` (ver abajo).

`restore.sh`:

- Comprueba las huellas del respaldo (`SHA256SUMS`): uno dañado o cambiado no se restaura.
- Se niega si el respaldo viene de una versión más nueva que el código de la máquina: esa
  versión guardó cosas que esta no entiende. Pon el código en esa versión y vuelve a instalar.
- Sin `--replace`, se niega si la base ya tiene personas: no pisa una instalación en uso.
- Detiene la app, el programador, el respaldo diario y el proxy: mientras restaura, nadie
  escribe ni entra.
- Carga el respaldo en una base aparte y deja sus archivos en una carpeta aparte. **Si algo
  falla hasta ahí, no cambió nada**: lo dice, y `docker compose up -d` deja la instalación como
  estaba. Por eso hace falta espacio libre para una segunda copia de la base y de los archivos.
- Recién entonces cambia la base y los archivos por los del respaldo.
- Arranca solo la app, sin proxy ni programador, y comprueba que la `MASTER_KEY` abre lo
  guardado. Si el respaldo es de una versión anterior, la migración lo lleva a la actual.
- Si la llave abre, levanta todo. Si no abre, deja todo detenido y lo dice: nadie alcanzó a
  usar la app con la llave equivocada. Corrige la llave en `.env` y corre
  `docker compose up -d`.

## Volver a la versión anterior

Las migraciones solo van hacia adelante, y lo que la versión nueva guardó queda en su formato
(ver el [ADR 0005](../adr/0005-version-de-esquema.md)): la versión anterior no lo abre. Por eso
volver atrás es **restaurar el respaldo de antes de actualizar**, no solo cambiar el código.
Si solo cambias el código, `migrate` se niega: ve que la base trae migraciones que esa versión no
tiene, no aplica nada y la app no arranca. Así la versión anterior no escribe sobre una base que
no entiende ([ADR 0061](../adr/0061-comparar-las-huellas-de-las-migraciones-aplicadas.md)). No
hay opción para saltarse esa comprobación: se restaura el respaldo.

Cada actualización con `./install.sh` deja ese respaldo antes de tocar nada:
`backups/mixto-<fecha>-antes-de-actualizar`, con la versión que corría en su `manifest.json`.
Si la versión nueva falla:

1. Pon el código en la versión anterior, la que dice ese `manifest.json`:

   ```
   git checkout <mixtoVersion del respaldo>
   ```

2. Vuelve a construir y arrancar esa versión, y restaura encima el respaldo de antes de
   actualizar:

   ```
   cd deploy/server
   ./install.sh
   ./restore.sh --replace backups/mixto-<fecha>-antes-de-actualizar
   ```

   `./install.sh` deja otro respaldo antes de cambiar (con lo que alcanzó a guardar la versión
   nueva, por si hace falta mirarlo) y construye la versión anterior. Después **avisa que Mixto Lab
   no arrancó: es lo esperado**. Si la versión nueva trajo migraciones, la migración de la
   anterior se niega a correr sobre esa base, y la app no arranca. El mismo aviso dice que es lo
   esperado y nombra el respaldo que hay que restaurar: el de antes de actualizar que hizo esta
   versión, no el que acaba de tomar. Sigue con esa orden, `restore.sh --replace`, que deja la
   base como estaba antes de actualizar y levanta todo.

   Si el aviso no nombra ningún respaldo, es que ninguno de los de antes de actualizar lo hizo
   la versión que pusiste: mira `mixtoVersion` en el `manifest.json` de cada uno, pon el código
   en esa versión y corre `./install.sh` otra vez.

   Si la versión nueva no trajo migraciones, `./install.sh` arranca la versión anterior sin
   avisar nada. Restaura igual: lo que guardó la versión nueva sigue en su formato.

   Si la actualización falló antes de arrancar, `./install.sh` ya dice qué respaldo usar.

Se pierde lo que se guardó entre la actualización y la vuelta atrás. Si eso importa, el respaldo
que dejó el paso 2 lo tiene, pero en el formato de la versión nueva.

## Comprobar un respaldo sin tocar la instalación

Las huellas se comprueban en cualquier máquina:

```
cd backups/mixto-20261118T030000Z && sha256sum -c SHA256SUMS
```

Para probar que restaura, haz el recorrido de "En una máquina nueva" en una máquina de prueba.
Es lo que hace la prueba de la tarea 19 (ver la bitácora de F0).
