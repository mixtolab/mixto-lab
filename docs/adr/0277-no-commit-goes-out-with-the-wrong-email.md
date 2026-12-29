# 0277. Ningún commit sale con un correo que no va

Fecha: 2026-12-28. Estado: propuesta, sin revisar.

## Contexto

El trabajo diario pasa a un repo público. Un commit lleva el nombre y el correo de quien lo escribió y
de quien lo guardó, y git los toma de la configuración general del equipo, que suele ser la de otro
trabajo. Una vez subido a un repo público, ese correo ya se pudo copiar: borrarlo después no sirve.
`check-agnostic.mjs` no lo ve, porque mira archivos y no commits.

## Decisión

Dos controles, cada uno en su lugar.

**Un freno en el clon, antes de subir.** `scripts/instalar-freno-de-autoria.mjs` guarda en ese clon, y
solo en él, el nombre y el correo elegidos, y pone un gancho `pre-push`. El gancho mira cada commit y
cada etiqueta anotada que el destino no tiene, y corta la subida entera si alguno lleva un correo que
no está permitido: en el autor, en quien lo guardó o en el mensaje.

- Es una lista de lo permitido y no de lo prohibido: así no hay que escribir en ninguna parte el correo
  que se quiere cuidar, y frena también uno en el que nadie pensó. Se permiten el correo elegido, los
  de `scripts/ganchos/permitidos.json` y los dominios reservados para ejemplos.
- El gancho se copia a la carpeta de git. Si corriera desde los archivos del repo, una rama anterior a
  este cambio no lo traería y subiría sin freno.
- Lo que el destino ya tiene se le pregunta al destino, en la dirección a la que git va a subir. Lo que
  el clon recuerda de ese nombre no sirve: el nombre pudo apuntar antes a otro repo, privado por
  ejemplo, y su historia pasaría por publicada. Si el destino no contesta, se revisa toda la historia.
- Mira también un correo escrito donde va el nombre. Un nombre en sí no lo juzga: eso lo hace el
  control de GitHub.
- Si algo falta (node, la lista, un objeto), la subida se corta.
- No se instala encima de otro gancho `pre-push`, ni si git mira otra carpeta de ganchos
  (`core.hooksPath`): quedaría puesto sin correr.

**Un control en GitHub, con la lista privada.** `scripts/check-commits.mjs` busca las palabras
prohibidas (ADR 0216) en los nombres, los correos y el mensaje de los commits de cada PR y de cada
subida a main. No usa la lista de correos permitidos, porque quien aporta desde afuera publica el
correo que quiera. Exige la lista donde ya la exige el ADR 0260.

Ningún aviso repite el correo ni la palabra, tampoco si git falla a medias. En un equipo dicen el commit
y el campo. En GitHub el control dice solo cuántos commits: ese registro es público, y con el commit y el
campo se adivina qué palabra está en la lista privada.

## Lo que se supone

- **Que el freno se instala en cada clon del que se sube.** git no deja que un repo ponga ganchos solo.
  Si falta, el control de GitHub impide que el commit entre a main por un PR, pero ya se subió a su rama.
- **Que nadie lo salta a propósito.** `git push --no-verify` no corre ganchos.
- **Que nadie cambia después la carpeta de ganchos** (`core.hooksPath`), como hacen los gestores de
  ganchos. git dejaría de llamar al freno sin decirlo. El instalador lo detecta si se vuelve a correr.
  El correo del clon sigue siendo el elegido, así que saldría solo un commit guardado con otro a mano.
- **Que quien elige el correo elige uno publicable.** Con la lista privada el instalador rechaza uno
  prohibido; sin ella avisa que no pudo comprobarlo.
- **Que las etiquetas salen de un clon con freno.** El control de GitHub mira commits, no etiquetas.
- **Que lo fusionado en GitHub lleva un correo publicable.** Ese correo lo pone la cuenta de quien
  fusiona («Keep my email addresses private»). El freno no lo ve, y el control lo mira cuando ya está
  en main.
- **Que el clon está al día con el destino.** Si no, no puede seguir lo que el destino dice tener: revisa
  de más y puede frenar un commit que ya está afuera. Se arregla con `git fetch`.

En un repo cuya historia ya lleva el correo no la limpia: el control mira solo lo que entra desde ahora.
