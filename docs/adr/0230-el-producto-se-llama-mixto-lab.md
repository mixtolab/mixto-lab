# 0230. El producto se llama Mixto Lab

Fecha: 2026-12-26. Estado: aceptada, sin revisar.

## Contexto

La marca se había cerrado con la empresa Mixto Lab y el producto Mixto. El 26-dic-2026 el equipo decidió
que el proyecto, la página y todo se llama Mixto Lab.

## Decisión

- Todo texto que se lee dice "Mixto Lab": la app en los dos idiomas, los correos, los documentos, los
  comentarios y `NOTICE`.
- Los nombres internos no cambian (propuesta, sin confirmar): paquetes `@mixto/*`, variables
  `MIXTO_*`, cookies, base de datos y tablas. Cambiarlos rompería instalaciones y no se ven.
- `pnpm check:agnostic` falla si un archivo escribe "Mixto" sin "Lab" (`productName` en
  `scripts/agnostic.config.json`). Mira todo archivo de texto y no solo lo visible: separar qué
  texto se muestra es frágil. Quedan fuera los archivos del logo, los dos del análisis de la marca,
  este registro y la prueba de la regla.
- El logo completo de la app pasa a la variante que ya estaba en la marca y usa el sitio,
  `docs/marca/logo/svg/mixtolab-logo-*.svg`, sin redibujar nada; el símbolo y los íconos no cambian.
  Una prueba compara los trazos de la app con ese archivo. Los archivos de `docs/marca/logo` que
  escriben "mixto" se quedan como están.

## Lo que se supone

Que "Mixto" con mayúscula siempre es el nombre. Si algún texto empieza una frase con la palabra
común, el control falla y se reescribe la frase: no se pierde ningún dato.
