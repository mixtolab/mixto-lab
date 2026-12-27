# Conexiones

Una conexión dice a qué fuente lee el espacio y con qué credencial, que se guarda cifrada y no se
vuelve a mostrar.

## Qué incluye

- `lista`: las conexiones del espacio, con el resultado de su última prueba.
- `crear`: elegir el conector, llenar sus campos y probar antes de crear.
- `probar-guardada`: probar la conexión ya creada.
- `cambiar-borrar`: editar los datos o eliminarla.
- `catalogo-cache`: las tablas de la fuente y la caché de resultados, dentro de la conexión.

## Cómo se llega

- Menú lateral, `@nav.connections`: `pantalla:/w/[slug]/connections`.
- Desde la lista, el enlace de conexión nueva: `pantalla:/w/[slug]/connections/new`.
- Desde la lista, el nombre de una conexión: `pantalla:/w/[slug]/connections/[id]`.

## Cómo se maneja

Antes: la fuente inventada. `V fuente` la crea e imprime los datos del formulario; el usuario es
distinto en cada copia, así que úsalo tal como lo imprime (aquí va como `USUARIO`, y `PUERTO` es
el del Postgres de la copia). El conector de la receta es el de PostgreSQL: los rótulos de sus
campos los declara él y por eso van escritos.

- **Lista vacía.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/connections + ver texto=@connections.empty`
- **Elegir conector y crear.** En una sola tanda:
  `V manejar --como ana abrir ruta=/w/espacio-de-prueba/connections + clic rol=link nombre=@connections.new + clic rol=link "nombre=Base de datos PostgreSQL" parcial=si + llenar etiqueta=@connections.form.name "valor=Ventas de prueba" + llenar etiqueta=Servidor valor=localhost + llenar etiqueta=Puerto valor=PUERTO + llenar "etiqueta=Base de datos" valor=postgres + llenar etiqueta=Usuario valor=USUARIO + llenar etiqueta=Contraseña valor=clave-inventada-de-verificacion + clic texto=@connections.form.advanced + elegir "etiqueta=Cifrado de la conexión" opcion=disable + clic rol=button nombre=@connections.form.test + ver texto=@connections.test.ok + clic rol=button nombre=@connections.form.create + ver rol=heading "nombre=Ventas de prueba"`
  Se ve `@connections.test.ok` antes de crear, y después la página de la conexión.
- **Probar la guardada.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/connections + clic rol=link "nombre=Ventas de prueba" parcial=si + clic rol=button nombre=@connections.test.saved + ver texto=@connections.test.ok`
- **Segunda vista, la lista.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/connections + ver rol=link nombre=@connections.testOk parcial=si`
- **Segunda vista, lo guardado.** `V base "select name, connector_id from connection"` da la
  conexión; la [auditoría](auditoria.md) muestra que se creó.
- **Eliminar.** En la página de la conexión, `nombre=@connections.delete.button` y después
  `nombre=@connections.delete.yes`; la lista vuelve a `@connections.empty`.

## Trampas

- `@connections.form.test` no cuenta como última prueba: la lista sigue en `@connections.neverTested` hasta
  probar la conexión **guardada**.
- El cifrado está dentro de las opciones avanzadas, plegadas. El Postgres de la copia no cifra:
  sin elegir «No cifrar» la prueba falla.
- En la lista, el estado de la prueba es parte del nombre del enlace: se busca con
  `rol=link` y `parcial=si`, no con `texto=`.
- Una conexión que usa un dataset no se puede eliminar: la pantalla lo dice (y la consola anota
  un 409). Es lo correcto; para ver la lista vacía, elimina una que ninguno use.
- Al editar, la contraseña aparece vacía: es lo correcto.
- La fuente inventada vive en el mismo Postgres que la base de la instancia; la instancia lo
  permite a propósito. Una instalación normal lo rechaza.
