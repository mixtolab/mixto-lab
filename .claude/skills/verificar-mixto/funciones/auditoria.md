# Auditoría

El registro de cada cambio del espacio: quién, cuándo, y cómo estaba y cómo quedó. No se edita.

## Qué incluye

- `lista`: los cambios, del más nuevo al más viejo.
- `filtros`: por acción y por persona.
- `detalle`: el antes y el después de un cambio.

## Cómo se llega

- Ajustes, sección `@settings.audit.title`: `pantalla:/w/[slug]/settings/audit`.

## Cómo se maneja

Antes: algún cambio hecho (la conexión de [conexiones](conexiones.md) sirve). Es la segunda vista
de casi todo cambio de las otras funcionalidades.

- **Leer.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/audit + leer`
- **Filtrar y ver el detalle.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/audit + elegir etiqueta=@settings.audit.filterAction opcion=@settings.audit.actions.connection_created + clic rol=button nombre=@settings.audit.apply + ver "texto=@settings.audit.by{name=Ana Prueba}" + clic texto=@settings.audit.detail + leer`
  Con una sola fila, se ve el antes (vacío) y el después, sin la contraseña.

## Trampas

- Con varias filas, `texto=@settings.audit.detail` es ambiguo: señala la fila con
  `dentro-rol=listitem dentro-texto=...`.
- Un secreto nunca aparece en el detalle: si ves uno, es una falla grave.
