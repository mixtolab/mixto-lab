---

name: verificar-mixto
description: Verificar Mixto Lab usándolo como una persona. Levanta una instancia propia desde una base vacía, la maneja en un navegador por rol y nombre accesible, deja evidencia y la limpia. Úsala siempre que haya que comprobar que algo de la app funciona de verdad (una pantalla, un formulario, un flujo como crear una conexión, un dataset o invitar a alguien), antes de dar por terminado un cambio visible, o cuando pidan "verifica que se puede...", "prueba en la app", "muéstrame que funciona" o capturas de pantalla.
---

# Verificar Mixto Lab como lo usa una persona

Las pruebas y los recorridos dicen que el código hace lo que alguien previó. Esto es otra cosa:
usar la app y mirar qué pasa. El resultado es evidencia que otro puede revisar.

Antes de manejar nada, abre `funciones/README.md` y el archivo de la funcionalidad que vas a
verificar: ahí están sus entradas, las órdenes exactas y las trampas. Si la funcionalidad tiene
varias entradas, comprobar una no es comprobarlas todas: di cuáles probaste.

Todo se pide con `.claude/skills/verificar-mixto/verificar` (abajo, `V`). Corre desde cualquier
carpeta de la copia.

## Arrancar

Basta con Node 24, `MIXTO_PG_PORT` y `FLOWS_ADMIN_DATABASE_URL` apuntando a un
Postgres de ese puerto en el mismo equipo, con un usuario que pueda crear bases y roles, y el
navegador de Playwright (`pnpm --filter @mixto/web exec playwright install chromium`, o su ruta en
`FLOWS_CHROMIUM_PATH`). Nunca leas ni escribas un archivo `.env`. Cada orden de terminal pierde las variables:
repite el `export` y el `source` en la misma orden que `V`.

```sh
.claude/skills/verificar-mixto/verificar construir
.claude/skills/verificar-mixto/verificar arrancar
```

- `construir` corre `pnpm build` y anota de qué fuentes salió.
- `arrancar` crea una base vacía, la migra y levanta la app construida en un puerto libre. Está
  usable cuando dice `lista:` con la dirección y la carpeta de evidencia. No usa los puertos ni las
  bases de los recorridos, así que no les estorba.
- Si cambias el código, `limpiar`, `construir` y `arrancar` de nuevo. `arrancar` se niega si la app
  armada no es la de las fuentes de ahora.

## Diagnóstico

```sh
.claude/skills/verificar-mixto/verificar diagnostico
```

Solo lee. Córrelo antes de la primera tanda y cada vez que algo se vea raro. Dice, una por una, si
la instancia es la de esta copia (su proceso, su puerto, su carpeta, su Postgres y su base), si
responde y si sirve la versión de esta rama (commit, fuentes y build). Con una sola `FALLA` no la
manejes: lo que veas no prueba nada sobre tu cambio.

## Manejar

```sh
V manejar [--como <persona>] [--telefono] <paso> [+ <paso>]...
```

Una orden es una **tanda**: los pasos se hacen en orden sobre una misma página y el primero que
falla la corta. Al terminar se guardan la sesión y la dirección, y la tanda siguiente de la misma
persona sigue desde ahí. **Lo escrito en un formulario y no enviado se pierde entre tandas**:
llena y envía en la misma. La primera tanda de cada persona empieza con `abrir`.

| Paso       | Datos                            | Qué hace                                           |
| ---------- | -------------------------------- | -------------------------------------------------- |
| `abrir`    | `ruta=/…` (o un enlace guardado) | va a una dirección de la instancia, y solo de ella |
| `clic`     | objetivo                         | hace clic                                          |
| `llenar`   | objetivo, `valor=`               | escribe en un campo (también el editor SQL)        |
| `elegir`   | objetivo, `opcion=`              | elige en una lista                                 |
| `marcar`   | objetivo                         | marca una casilla                                  |
| `subir`    | objetivo, `archivo=`             | sube un archivo (ruta absoluta, inventado)         |
| `tecla`    | `tecla=Enter`, objetivo opcional | aprieta una tecla                                  |
| `ver`      | objetivo, `plazo=<segundos>`     | espera hasta que se vea; si no, falla              |
| `no-ver`   | objetivo, `plazo=`               | espera a que no se vea                             |
| `guardar`  | objetivo, `como=x`               | anota un valor de la pantalla; después, `{{x}}`    |
| `leer`     |                                  | la pantalla como la lee un lector de pantalla      |
| `captura`  | `nombre-de-archivo=`             | captura y pantalla leída, a la evidencia           |
| `recargar` |                                  | recarga la página                                  |

**El objetivo** es una de estas tres: `rol=button nombre=…`, `etiqueta=…` (campos de formulario;
una contraseña no tiene rol) o `texto=…`. Coincide exacto; con `parcial=si`, por un trozo. Para
elegir entre dos iguales, acota: `dentro-rol=form dentro-nombre=…` o
`dentro-rol=listitem dentro-texto=…`. No hay coordenadas ni «el segundo de la lista».

**Los textos de la app se piden por su clave de idioma**: `@connections.new`, y con parámetros
`@home.welcome{workspace=Espacio de prueba}`. Las claves están en `apps/web/messages/es.json`:
búscalas ahí (`grep -n "texto que ves" apps/web/messages/es.json`), no las adivines. Los rótulos
de los campos de un conector los declara el conector y van escritos. Pon entre comillas todo
`clave=valor` con espacios o llaves: `"valor=Ana Prueba"`.

Si un paso falla, se imprime la pantalla (resumida) con los nombres que sí existen: léelos y
corrige el paso. Si la pantalla muestra una falla de la app, esa es tu respuesta; no cambies la
receta para esquivarla. Un `AVISO` (error en la página, en la consola o respuesta 500) se explica
en tu reporte.

Otras órdenes:

- `V fuente`: crea una base de origen inventada (un esquema y una cuenta de solo lectura en el
  Postgres de la copia) y dice con qué datos se conecta.
- `V base "select …"`: una consulta de **solo lectura** a la base de la instancia.

## Evidencia

Todo queda en `~/.mixto/evidencia/<rama>/<hora>-<letras>/`, fuera del repo (otra carpeta padre con
`MIXTO_EVIDENCIA_DIR`): `registro.md` con cada paso y su resultado, un `.aria.txt` y un `.png` por
cada paso que hizo algo, y al limpiar, `servidor.log`.

Una verificación vale cuando tiene las tres cosas:

1. **La acción**, hecha por donde la hace una persona. No sirve llamar a la API ni escribir en la
   base para producir el estado que se quiere mostrar.
2. **El estado que resulta**, comprobado con un paso `ver`: una captura tomada justo después de un
   clic puede mostrar todavía lo de antes.
3. **Una segunda vista** que confirme lo guardado: `recargar`, otra pantalla (la lista, la
   auditoría), la sesión de otra persona o `V base`.

Mira las capturas antes de afirmar algo sobre cómo se ve. En el reporte: qué entrada usaste, qué
hiciste, qué viste, la carpeta de la evidencia, y lo que no pudiste probar y por qué. Algo que no
se pudo probar por una entrada no queda probado por otra.

La evidencia tiene datos inventados, pero incluye enlaces de un solo uso en las pantallas
guardadas: no la subas a ningún lado.

## Limpieza

```sh
.claude/skills/verificar-mixto/verificar limpiar
```

Siempre al terminar, también si algo falló, y también si `arrancar` se cortó o lo mataron a la
mitad. Detiene **por su número de proceso** solo lo que arrancó esta instancia: el servidor hereda
al nacer una marca única, y se lo reconoce por ella aunque su número no haya quedado anotado.
Después borra su base, la fuente inventada y su carpeta temporal, comprueba que no quedaron y dice
dónde sigue la evidencia, que no toca. Si no puede, lo dice y deja anotado el estado para
repetirlo.

**Nunca mates un proceso que no arrancaste tú**, ni por nombre (`pkill`, `killall`): en la máquina
corren otros trabajos, y varios son otras copias de Mixto Lab con el mismo nombre de proceso. No hay
que cerrar nada más: el navegador se cierra al terminar cada tanda.

## Cuando algo no anda

- `ya hay una instancia anotada`: es de esta copia. `diagnostico`; si no sirve, `limpiar`.
- `otra orden de verificación sigue corriendo`: espera a que termine tu otra orden.
- `la base … ya existe y no hay estado que diga de quién es`: alguien borró
  `~/.mixto/verificar/`. No la borres sin saber que es tuya: pregunta.
- La app no responde pero el proceso vive: `limpiar` y `arrancar`; el registro queda en la
  evidencia.

## Mantener el mapa

Si tu cambio agrega, quita o cambia un camino de una persona, actualiza su archivo de `funciones/`
en el mismo PR, y comprueba las órdenes que toques manejándolas. La comprobación
(`node scripts/check-feature-map.mjs`) solo ve pantallas, secciones y claves: que una receta
siga funcionando no lo ve nadie si no la corres.
