# 0018. Recorridos de punta a punta en la revisión automática

Fecha: 2026-11-17. Estado: aceptada. Tarea 16 de F0. Lo marcado como propuesta no estaba pedido.

## Decisión

- **Playwright, con la versión fija** (`@playwright/test` 1.63.0 en `apps/web`). Es lo que el plan
  fija para los flujos. Los recorridos viven en `apps/web/e2e/*.spec.ts` y Vitest no los toca
  (`exclude` en `vitest.config.ts`): necesitan la app construida, una base y un navegador, y por
  eso no forman parte de `pnpm test`.
- **Cinco recorridos, uno por archivo**, los de la condición de la tarea: primer arranque, entrar
  y salir, invitar y aceptar, cambiar un rol y quitar a un miembro, y cambiar el tema. Cada uno
  parte de la instalación vacía y pasa por la pantalla como lo haría una persona: no inventa
  atajos hacia la base, salvo en un caso (ver abajo).
- **Contra la app construida, no contra el modo de desarrollo.** `e2e/serve.ts` crea una base
  nueva (`mixto_flows`), aplica las migraciones y arranca la app con variables inventadas.
  Playwright la levanta y la apaga sola. Así los recorridos prueban lo que se despliega.
- **Uno a la vez.** Todos comparten una instalación; cada recorrido la deja vacía antes de
  empezar (`resetInstallation`). El registro de auditoría no deja vaciarse porque la base lo
  impide, y ese vaciado es el único lugar del repo que lo salta: en esta base de pruebas, y solo
  durante el vaciado, se pone `session_replication_role = replica`.
- **El tema se cambia escribiendo en la base** porque el editor de tema llega en F3. Es lo mismo
  que hará ese editor: un color nuevo en la base se ve en la petición siguiente, sin
  recompilar. Cuando exista el editor, el recorrido pasa a usar su pantalla.
- **Los textos se buscan en español**, el idioma con el que corre el navegador de los recorridos.
  Cambiar un texto de la interfaz rompe un recorrido a propósito: el recorrido dice lo que ve la
  persona. Un cambio de texto va con el arreglo del recorrido.
- **Un trabajo propio en la revisión automática ("Flujos")**, con Postgres 16, que construye la
  app, instala el navegador y corre los recorridos. Si falla, sube el informe y las capturas.
  Es bloqueante igual que los otros. Sin reintentos: un recorrido que a veces falla es un
  defecto, no un trámite.
- **Los datos son inventados** (`e2e/helpers.ts`): personas con correos de ejemplo, un espacio de
  prueba y llaves que no abren nada fuera de esa base.

## Propuestas (no pedidas en el plan)

- **El trabajo de flujos es el séptimo** de la revisión automática, además de los seis que ya
  había (agnosticismo, lint, tipos, pruebas, build y migraciones).
- **Medir la vara con el mismo armado** (`pnpm --filter @mixto/web medir`,
  `e2e/medir-vara.ts`): reutiliza el arranque y el primer arranque de los recorridos para medir
  tiempos, peso y contraste. Los resultados van en el registro interno.
- **Dos recorridos extra** dentro de los archivos de arriba: los diez intentos fallidos que
  bloquean el siguiente (en "entrar y salir") y el cambio de idioma (en "cambiar el tema").

## Lo que sigue

La tarea 20 suma sus dos recorridos (recuperar la contraseña con y sin correo) a estos cinco.
Cada fase que agregue una pantalla de uso diario suma el suyo; los recorridos no reemplazan las
pruebas de cada pieza, las completan.
