# El espacio y sus ajustes

La portada de un espacio y sus ajustes generales (nombre, zona horaria, idioma, formato de números y
fechas, moneda e inicio de semana).

## Qué incluye

- `portada`: el saludo, las cifras del espacio, los primeros pasos y lo que hay para abrir.
- `marco`: barra lateral, barra superior, buscador y el menú para crear.
- `ajustes`: la entrada a Ajustes, que lleva a la primera sección que el rol permite.
- `general`: cambiar los datos del espacio.

## Cómo se llega

- Al entrar, o desde `@nav.home` en el menú lateral: `pantalla:/w/[slug]`.
- Menú lateral, `@nav.settings`: `pantalla:/w/[slug]/settings`.
- El buscador: el botón `@shell.search.open` de la barra superior, o Ctrl K en cualquier pantalla.
- El menú para crear: el botón `@shell.create.label` de la barra superior.
- Ajustes, sección `@settings.general.title`: `pantalla:/w/[slug]/settings/general`.

## Cómo se maneja

- **Portada.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba + ver rol=heading "nombre=@home.welcome{workspace=Espacio de prueba}"`
- **Buscador.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba + tecla tecla=Control+k + ver rol=dialog nombre=@shell.search.title`
- **Crear.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba + clic rol=button nombre=@shell.create.label + ver rol=menuitem nombre=@shell.create.connection`
- **General.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/general + ver etiqueta=@forms.workspace.name`
  Para guardar un cambio, llena el campo y usa el botón `@forms.save` en la misma tanda; confirma
  con `recargar` y con la [auditoría](auditoria.md).

## Trampas

- Las listas de zona horaria y moneda son muy largas: en la terminal salen resumidas y enteras en
  la evidencia.
- En la barra superior, el buscador dice `@shell.search.open` y los buscadores de las listas,
  `Buscar`: pide el nombre exacto.
- `/w/[slug]/settings` no pinta nada propio: redirige, o dice que falta el permiso.
