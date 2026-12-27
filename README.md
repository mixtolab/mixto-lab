# Mixto Lab

Plataforma de análisis de datos autocontenida: cada instalación conecta sus fuentes, arma páginas
con tablas, tarjetas y gráficos, define su tema y configura su agente, todo desde la misma app.

Código abierto bajo la licencia Apache 2.0. Ver [LICENSE](LICENSE) y [NOTICE](NOTICE).

El proyecto está en construcción y todavía no tiene versiones publicadas.

- Instalar: [guía de instalación](docs/instalacion.md).
- Aportar: [cómo aportar](CONTRIBUTING.md).
- Reportar una falla de seguridad: [seguridad](SECURITY.md).

## Requisitos

- Node.js 24 (ver `.nvmrc`)
- pnpm 10 (`corepack enable`)
- Postgres 16 o superior

## Comandos

| Comando                             | Qué hace                                                            |
| ----------------------------------- | ------------------------------------------------------------------- |
| `pnpm install`                      | Instala dependencias                                                |
| `pnpm lint`                         | Lint, formato y regla de dependencias                               |
| `pnpm typecheck`                    | Tipos en todos los paquetes                                         |
| `pnpm test`                         | Pruebas unitarias                                                   |
| `pnpm --filter @mixto/web test:e2e` | Recorridos de punta a punta (app construida, Postgres y Playwright) |
| `pnpm --filter @mixto/web medir`    | Medición de tiempos y tamaños de la app                             |
| `pnpm build`                        | Build de la app                                                     |
| `pnpm check:agnostic`               | Regla de agnosticismo                                               |
| `pnpm connector:new <id>`           | Crea un conector nuevo desde la plantilla                           |
| `pnpm conformance:connectors`       | Suite de conformidad de todos los conectores                        |

## Estructura

```
apps/web/            App Next.js: pantallas, rutas de API, sesión
packages/core/       Contrato: esquemas, permisos, errores, cifrado, configuración
packages/db/         Esquema de la base de configuración, migraciones, consultas
packages/platform/   Adaptadores (caché, archivos, tareas, registro) y sus suites de conformidad
packages/connectors/ Contrato del conector, registro y conectores de prueba
packages/widgets/    Registro de widgets
packages/tools/      Contrato de las herramientas que un agente puede pedir, y su suite
packages/agent/      Base del agente
docs/adr/            Una decisión por archivo (índice en docs/adr/README.md)
docs/conectores/     Guía para escribir un conector (docs/conectores/guia.md)
packages/connector-plantilla/ Plantilla para partir de un conector nuevo
docs/instalacion.md  Guía de instalación
apps/web/e2e/        Recorridos de punta a punta
```

Regla de dependencias: `core` no importa a nadie y nadie importa `apps/web`. La revisa
`scripts/check-deps.mjs` dentro de `pnpm lint`.
