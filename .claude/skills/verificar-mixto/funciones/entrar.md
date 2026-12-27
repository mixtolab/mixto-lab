# Entrar y primer arranque

La primera persona crea la instalación y su espacio. Después se entra con correo y contraseña, y
quien olvidó la suya la recupera con un enlace.

## Qué incluye

- `primer-arranque`: crear a quien es propietario y el primer espacio; después, esa pantalla se cierra.
- `entrar-salir`: entrar con correo y contraseña, y salir desde el menú de la cuenta.
- `olvide`: pedir cómo recuperar la contraseña.
- `clave-nueva`: elegir otra contraseña con un enlace de un solo uso.
- `enlace-de-entrada`: entrar con un enlace que llega por correo.

## Cómo se llega

- La dirección raíz, `pantalla:/`, no muestra nada propio: lleva a lo que toque.
- Con la instalación vacía, cualquier dirección lleva a `pantalla:/setup`.
- La entrada es `pantalla:/login`; se llega también al salir.
- `pantalla:/sign-out-failed` aparece solo si la salida no pudo cerrar la sesión (base caída):
  avisa que sigue abierta y deja volver a intentarlo. Lo prueba `salida-fallida.spec.ts`.
- Desde la entrada, el enlace `@auth.signIn.forgot` lleva a `pantalla:/forgot-password`.
- El enlace de contraseña nueva abre `pantalla:/reset-password/[token]`. Lo genera quien
  administra, en [miembros](miembros.md).
- `pantalla:/login/link` es la entrada por enlace y solo existe en una instalación con correo.

## Cómo se maneja

- **Primer arranque.** Todo en una sola tanda: el formulario no sobrevive a la tanda siguiente.
  `V manejar --como ana abrir ruta=/setup + llenar etiqueta=@setup.ownerName "valor=Ana Prueba" + llenar etiqueta=@setup.email valor=ana@ejemplo.test + llenar etiqueta=@setup.password valor=clave-larga-inventada-1 + llenar etiqueta=@setup.passwordConfirm valor=clave-larga-inventada-1 + llenar etiqueta=@forms.workspace.name "valor=Espacio de prueba" + elegir etiqueta=@forms.workspace.currency opcion=CLP + clic rol=button nombre=@setup.submit + ver rol=heading "nombre=@home.welcome{workspace=Espacio de prueba}"`
  Se ve el saludo del espacio. Segunda vista: `V base "select count(*) from workspace"` da 1.
- **Salir.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba + clic rol=button nombre=@shell.userMenu + clic rol=menuitem nombre=@auth.signOut + ver rol=heading nombre=@auth.signIn.title`
- **Entrar.** `V manejar --como ana abrir ruta=/login + llenar etiqueta=@auth.signIn.email valor=ana@ejemplo.test + llenar etiqueta=@auth.signIn.password valor=clave-larga-inventada-1 + clic rol=button nombre=@auth.signIn.submit + ver rol=heading "nombre=@home.welcome{workspace=Espacio de prueba}"`
- **Olvidé.** `V manejar --como nadie abrir ruta=/login + clic rol=link nombre=@auth.signIn.forgot + ver rol=heading nombre=@auth.forgot.title`
- **Clave nueva.** Con el enlace guardado como `{{clave}}` (receta en [miembros](miembros.md)):
  `V manejar --como olvido abrir "ruta={{clave}}" + ver rol=heading nombre=@auth.reset.title`
  y se llenan los dos campos y se envía con `nombre=@auth.reset.submit`.

## Trampas

- La instancia no tiene correo: «olvidé» solo dice que se le pida un enlace a quien administra, y
  `/login/link` responde 404. Ninguna de las dos es una falla.
- Después del primer arranque, `/setup` responde 404 a propósito.
- Una contraseña armada con el nombre o el correo se rechaza. La de la receta sirve.
