# Apariencia y tema

El tema guardado del espacio (colores, letra y esquinas) y el modo claro u oscuro que elige cada
persona.

## Qué incluye

- `tema`: los valores del tema del espacio, en claro y en oscuro, de solo lectura.
- `tema-de-fabrica`: el aviso de que hay un tema de fábrica nuevo, para un espacio que cambió el suyo
  sobre uno anterior: qué textos dejarían de leerse, qué valores cambian y el botón para aceptarlo.
- `catalogo`: todos los valores del sistema de diseño con ese tema.
- `graficos`: gráficos de muestra, con datos inventados, con ese tema y con los números y la moneda del
  espacio. Uno es de tiempo: sus marcas caen en las medianoches de la zona del espacio.
- `componentes`: las piezas base en sus variantes y estados, y el catálogo de estados de los datos.
- `modo`: claro, oscuro o según el sistema, desde el menú de la cuenta.

## Cómo se llega

- Ajustes, sección `@settings.appearance.title`: `pantalla:/w/[slug]/settings/appearance`.
- Desde ahí, el enlace a todos los valores: `pantalla:/w/[slug]/settings/appearance/catalog`.
- Desde Apariencia, el enlace a los gráficos de muestra:
  `pantalla:/w/[slug]/settings/appearance/charts`.
- Desde Apariencia, el enlace a las piezas base:
  `pantalla:/w/[slug]/settings/appearance/components`.
- El modo, desde el menú de la cuenta, en cualquier pantalla del espacio.

## Cómo se maneja

- **Ver el tema y el catálogo.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/appearance + ver rol=heading nombre=@settings.appearance.light + clic rol=link nombre=@settings.appearance.catalog.open + ver rol=heading nombre=@settings.appearance.catalog.title`
- **Ver los gráficos.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/appearance + clic rol=link nombre=@settings.appearance.charts.open + ver rol=heading nombre=@settings.appearance.charts.title + ver rol=figure nombre=@settings.appearance.charts.bars + captura nombre-de-archivo=graficos`
- **Ver y usar los componentes.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/appearance + clic rol=link nombre=@settings.appearance.components.open + ver rol=heading nombre=@uiCatalog.title + clic rol=button nombre=@uiCatalog.sample.openDialog + ver rol=dialog nombre=@uiCatalog.sample.dialogTitle + captura nombre-de-archivo=dialogo + tecla tecla=Escape + no-ver rol=dialog nombre=@uiCatalog.sample.dialogTitle + captura nombre-de-archivo=componentes`
- **Modo oscuro.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba + clic rol=button nombre=@shell.userMenu + clic rol=menuitemradio nombre=@mode.dark + captura nombre-de-archivo=oscuro`
  y después `recargar` con otra `captura`: el modo se mantiene.
- **Volver a claro.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba + clic rol=button nombre=@shell.userMenu + clic rol=menuitemradio nombre=@mode.light`

## Trampas

- Un color no se ve en `leer`: la prueba de un cambio de color es la captura. Mírala.
- El aviso `@settings.appearance.factoryOffer.title` no sale en una instancia recién arrancada: su
  tema no tiene cambios y sigue al de fábrica. Hace falta un tema guardado por una app anterior, y eso
  no se produce desde la pantalla: lo cubre el recorrido `tema-de-fabrica.spec.ts`.
- Hoy el tema no se edita desde la pantalla; solo se acepta uno de fábrica nuevo. Si tu tarea agrega esa edición, actualiza este mapa.
- Los gráficos van en lienzo: de lo dibujado, `leer` solo da el nombre y el resumen para lector de
  pantalla (ahí se ven los valores escritos). Se dibujan cuando la letra del tema está cargada (como
  mucho unos segundos después): mira la captura.
- La captura de teléfono se hace con `--telefono`.
