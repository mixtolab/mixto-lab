# 0238. Una carga antigua se sigue leyendo como se leyó

Fecha: 2026-12-27. Estado: propuesta. Corrige el ADR 0224 en lo ya guardado.

## Contexto

Antes del ADR 0224 la marca decimal venía puesta en «punto», y «punto» no aceptaba separador de
miles. El 0224 dio otro sentido a «punto» (la coma separa miles) y conservó lo guardado. Al
refrescar una carga antigua, un `2,500` que antes hacía fallar la columna numérica pasaba a leerse
2500, sin que nadie lo hubiera elegido. La revisión lo anotó.

## Decisión (propuesta)

- Dos opciones nuevas, que dicen lo que se hacía antes: marca decimal `plain` («Punto, sin separador
  de miles») y orden de fechas `iso` («Solo año-mes-día»).
- Lo guardado antes del 0224 pasa a ellas al convertirse (`readAsBefore`), salvo una coma elegida.
  No se sabe si «punto» se eligió o venía puesto, así que se lee igual que entonces.
- Si un valor pide otra lectura, la carga falla como antes y el aviso dice que se elija la marca o
  el orden. La persona lo cambia en «Cambiar y cargar de nuevo».
- Lo que la pantalla propone al cargar de nuevo sale convertido a la versión de hoy: antes se
  proponían las opciones tal como se guardaron, y se habrían leído con las reglas nuevas.
- Ajustes guardados: versión 5 en archivos subidos y 4 en archivos de afuera.

## Lo que se supone

Que no hay cargas hechas entre el 0224 y este cambio que haya que distinguir: todavía no hay
instalaciones en uso. Si las hubiera, una carga antigua refrescada en ese tiempo quedó guardada como
«punto» con miles, y así sigue; se cambia a mano.
