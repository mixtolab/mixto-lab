# Herramientas de los agentes

Cada herramienta que la app ofrece a un agente es una carpeta de aquí con su `index.ts`, que exporta
`tool` (ADR 0258 y 0262). La carpeta se llama igual que la herramienta. Sumar una es crear su
carpeta: no se toca ningún archivo de fuera.

```ts
import { defineTool } from "@mixto/tools";
import type { AgentToolServices } from "../../agent-door/services";

export const tool = defineTool<AgentToolServices>()({
  /* manifest, input, output, run */
});
```

Solo el registro generado importa una herramienta; lo comprueba `scripts/check-deps.mjs`. Nadie más
llama a su `run`: a una herramienta la ejecuta `runTool`, con sus permisos, topes y registro.
