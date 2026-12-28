# Cómo aportar

Gracias por querer aportar a Mixto Lab. El proyecto está en construcción y todo se trabaja por pull
request.

## Preparar el entorno

- Node.js 24 (ver `.nvmrc`), pnpm 10 (`corepack enable`) y Postgres 16 o superior.
- `pnpm install`
- Las pruebas que usan una base leen `TEST_DATABASE_URL`, por ejemplo
  `postgres://postgres:postgres@localhost:5432/postgres`.
- Docker en marcha: sin él fallan las pruebas de la compuerta (`scripts/compuerta.test.mjs`).

## Antes de abrir un pull request

Estos comandos tienen que pasar:

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm check:agnostic
```

Si el PR cambia o borra una prueba de `main`, la compuerta del CI pide decirlo
([ADR 0119](docs/adr/0119-la-compuerta-de-pruebas-desde-main.md)). El aviso trae la línea lista
para pegar en la descripción del PR, dentro de un bloque `compuerta`; solo se escribe la razón.

## Capturas de referencia

Los componentes se comparan contra capturas, y hay un juego por sistema: `*-darwin.png` (macOS) y
`*-linux.png`, el que compara CI. Si cambias cómo se ve un componente, o agregas uno, retoma las de
Linux desde cualquier equipo con Docker y el Postgres de los recorridos
(`FLOWS_ADMIN_DATABASE_URL`):

```sh
pnpm capturas:linux
```

Arma la app, dibuja en una imagen fija de Playwright, la misma que usa CI, y reescribe solo las de
Linux que cambiaron o faltan. Mira cada diferencia antes de guardarla. Correr los recorridos en un
Mac sin ese comando no toca las de Linux.

## Reglas del código

- TypeScript estricto. Nada de `any` ni `!` para callar al compilador.
- `core` no importa a nadie y nadie importa `apps/web`. Cada paquete declara en su `package.json`
  los paquetes del repo que usa.
- Ningún archivo del producto nombra una plataforma ni un cliente, ni fija zona horaria, moneda o
  país para escribir números y fechas: todo eso es configuración.
- Ningún texto visible va escrito en un componente: pasa por las claves de idioma (es, en).
- Los colores salen del tema guardado.
- Todo documento guardado lleva su versión de esquema. Cambiar un esquema exige su conversión, con
  su prueba.
- Una migración que ya está en `main` no se edita, no se borra y no se renombra: el cambio va en
  una migración nueva.
- Los datos de prueba son siempre inventados.
- No se copia código, diseño, textos ni nombres de otros productos.

## Con qué correo salen tus commits

El nombre y el correo de cada commit quedan a la vista de cualquiera. Si en tu equipo git usa un correo
que no quieres publicar, elige otro solo para este clon:

```sh
node scripts/instalar-freno-de-autoria.mjs --nombre "<tu nombre>" --correo <tu correo>
```

Sirve el correo oculto que da GitHub en Settings > Emails. Además deja un freno: `git push` se corta si
algún commit que el destino no tiene lleva otro correo
([ADR 0277](docs/adr/0277-ningun-commit-sale-con-un-correo-que-no-va.md)). No cambia la configuración
general de git.

## Decisiones

Cada decisión técnica va como un documento corto en `docs/adr`, con su fila en
[el índice](docs/adr/README.md). Un conector nuevo parte de [la guía](docs/conectores/guia.md).

Los mensajes de commit y la documentación van en español llano.

## Licencia

Lo que aportes queda bajo la licencia [Apache 2.0](LICENSE), como dice su sección 5.
