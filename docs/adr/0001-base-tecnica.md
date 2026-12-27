# 0001. Base técnica

Fecha: 2026-11-17. Estado: aceptada.

## Decisión

- TypeScript estricto sobre Node 24 LTS, un solo lenguaje para interfaz, servidor, conectores y agente.
- Monorepo con pnpm y Turborepo: seis paquetes (`core`, `db`, `platform`, `connectors`,
  `widgets`, `agent`) y una app (`apps/web`).
- Los paquetes internos exportan su código TypeScript directo (`exports: ./src/index.ts`);
  la app los transpila. No hay paso de build por paquete.
- Next.js con App Router y React 19 para la app.
- Biome para lint y formato: una sola herramienta, rápida, sin plugins.
- Vitest para pruebas unitarias.
- Regla de dependencias propia (`scripts/check-deps.mjs`): `core` no importa a nadie, nadie
  importa la app, y cada import entre paquetes está declarado.

## Por qué

Un solo lenguaje y un contrato compartido (`core`) entre la app, los conectores y el agente.
Los paquetes separados permiten probar cada pieza aislada. Exportar el código fuente evita
builds intermedios que se desincronizan.
