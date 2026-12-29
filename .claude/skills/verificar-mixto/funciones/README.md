# Mapa de funcionalidades de Mixto Lab

Qué hay en la app, cómo llega una persona a cada cosa y cómo se comprueba. Lee este índice y abre
solo el archivo de lo que vas a verificar. Cómo se levanta y se maneja la app está en
[`../SKILL.md`](../SKILL.md).

## Estado de partida de todas las recetas

- Una instancia recién arrancada (`verificar arrancar`) está **vacía**: sin personas ni espacio.
  La primera tanda es el primer arranque de [entrar](entrar.md); las demás recetas la suponen
  hecha, con Ana (`--como ana`) dentro del espacio `espacio-de-prueba`.
- `V` es `.claude/skills/verificar-mixto/verificar`.
- Las personas y las claves de las recetas son inventadas.

## Funcionalidades

- [Entrar y primer arranque](entrar.md): crear la instalación, entrar, salir y recuperar la clave.
- [Conexiones](conexiones.md): crear, probar, cambiar y borrar la conexión a una fuente.
- [Datasets y editor SQL](datasets.md): escribir una consulta, ejecutarla, guardar y publicar.
- [Modelos de datos](modelos.md): reunir datasets, unirlos, definir métricas y publicar.
- [Miembros y permisos](miembros.md): invitar, aceptar, cambiar roles y ver qué no se puede.
- [Apariencia y tema](apariencia.md): el tema del espacio y el modo claro u oscuro.
- [Agentes](agentes.md): el interruptor, el tope de llamadas y la actividad de los agentes.
- [Auditoría](auditoria.md): quién cambió qué.
- [El espacio y sus ajustes](espacio.md): la portada del espacio y los ajustes generales.
- [La cuenta propia](cuenta.md): datos, contraseña y sesiones de quien entró.
- [Páginas](paginas.md): abrir una página publicada y ver cada widget en su estado.

## Forma de cada archivo

Un título `#`, un párrafo y estas cuatro secciones, en este orden:

1. `## Qué incluye`: una línea por subfuncionalidad, con un nombre corto.
2. `## Cómo se llega`: cada entrada desde la persona. Cada pantalla que cubre el archivo se nombra
   aquí como `` `pantalla:/ruta` ``, con la ruta de su carpeta en la app sin los grupos `(…)`.
3. `## Cómo se maneja`: cada acción con su orden exacta y lo que se debe ver.
4. `## Trampas`.

Sin detalles de implementación. Un texto de la app se cita con su clave de idioma
(`@connections.new`), no copiado, también al describir un menú o un botón. Lo que no sale de las claves de la app (un dato inventado, o el
rótulo de un campo que declara un conector) va escrito.

`node scripts/check-feature-map.mjs` da rojo si una pantalla no está en ningún archivo, si el mapa
nombra una que ya no existe, si falta una sección, si un archivo no está en este índice o si cita
una clave de idioma que no está en `es` y en `en`. Corre sola con las pruebas de `scripts/`. Una
pantalla que no deba estar va, con su razón, en [`../sin-mapa.json`](../sin-mapa.json).
