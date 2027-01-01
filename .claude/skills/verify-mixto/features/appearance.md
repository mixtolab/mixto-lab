# Appearance and theme

The workspace's saved theme (colors, typeface and corners) and the light or dark mode that each person
chooses.

## What it covers

- `theme`: the values of the workspace theme, in light and in dark, read-only.
- `factory-theme`: the notice that there is a new factory theme, for a workspace that changed its own
  on top of an earlier one: which texts would stop being readable, which values change and the button
  to accept it.
- `catalog`: all the design system values with that theme.
- `charts`: sample charts, with made-up data, with that theme and with the workspace's numbers and
  currency. One is a time chart: its marks fall on the midnights of the workspace's time zone.
- `components`: the base pieces in their variants and states, and the catalog of data states.
- `mode`: light, dark or following the system, from Settings.

## How to get there

- Settings, section `@settings.appearance.title`: `screen:/w/[slug]/settings/appearance`.
- From there, unfolding `@settings.appearance.developers`, the link to all the values: `screen:/w/[slug]/settings/appearance/catalog`.
- From the same place, the link to the sample charts:
  `screen:/w/[slug]/settings/appearance/charts`.
- From the same place, the link to the base pieces:
  `screen:/w/[slug]/settings/appearance/components`.
- The mode, in Settings, section `@account.preferences.title`:
  `screen:/w/[slug]/settings/preferences`.

## How to drive it

- **See the theme and the catalog.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/appearance + ver rol=heading nombre=@settings.appearance.title + clic texto=@settings.appearance.developers + clic rol=link nombre=@settings.appearance.catalog.open + ver rol=heading nombre=@settings.appearance.catalog.title`
- **See the charts.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/appearance + clic texto=@settings.appearance.developers + clic rol=link nombre=@settings.appearance.charts.open + ver rol=heading nombre=@settings.appearance.charts.title + ver rol=figure nombre=@settings.appearance.charts.bars + captura nombre-de-archivo=graficos`
- **See and use the components.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/appearance + clic texto=@settings.appearance.developers + clic rol=link nombre=@settings.appearance.components.open + ver rol=heading nombre=@uiCatalog.title + clic rol=button nombre=@uiCatalog.sample.openDialog + ver rol=dialog nombre=@uiCatalog.sample.dialogTitle + captura nombre-de-archivo=dialogo + tecla tecla=Escape + no-ver rol=dialog nombre=@uiCatalog.sample.dialogTitle + captura nombre-de-archivo=componentes`
- **Dark mode.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/preferences + clic rol=button nombre=@mode.dark + captura nombre-de-archivo=oscuro`
  and then `recargar` with another `captura`: the mode stays.
- **Back to light.** `V manejar --como ana abrir ruta=/w/espacio-de-prueba/settings/preferences + clic rol=button nombre=@mode.light`

## Pitfalls

- A color is not seen in `leer`: the proof of a color change is the screenshot. Look at it.
- The notice `@settings.appearance.factoryOffer.title` does not appear in a freshly started instance:
  its theme has no changes and follows the factory one. It takes a theme saved by an earlier app, and
  that cannot be produced from the screen: the walk `tema-de-fabrica.spec.ts` covers it.
- Today the theme is not edited from the screen; you can only accept a new factory one. If your task
  adds that editing, update this map.
- The charts are drawn on canvas: of what is drawn, `leer` only gives the name and the screen reader
  summary (the written values are seen there). They are drawn once the theme's typeface is loaded (a
  few seconds later at most): look at the screenshot.
- The phone screenshot is taken with `--telefono`.
