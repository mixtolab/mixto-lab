# La cuenta propia

Lo que cada persona cambia de sí misma: sus datos, su idioma, su contraseña y sus sesiones.

## Qué incluye

- `datos`: el nombre.
- `idioma`: el idioma en que se ve la app.
- `clave`: cambiar la contraseña.
- `sesiones`: las sesiones abiertas y cerrarlas.

## Cómo se llega

- Menú de la cuenta, `@account.title`: `pantalla:/account`.

## Cómo se maneja

- **Ver.** `V manejar --como ana abrir ruta=/account + ver rol=heading nombre=@account.title + leer`
- **Cambiar algo.** Con la salida de `leer`, señala el campo por su etiqueta dentro de su
  sección y confirma con `recargar`.

## Trampas

- Cambiar la contraseña deja inservible la de las recetas de [entrar](entrar.md): anótala.
- El idioma cambia los nombres accesibles. Las claves `@…` se leen siempre del español: con la app
  en inglés no calzan. Vuelve a español antes de seguir.
