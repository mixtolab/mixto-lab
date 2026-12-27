import { setFlagsFromString } from "node:v8";

/**
 * Hace que el tope de memoria de un hilo (`resourceLimits`) valga. Si el proceso arrancó con
 * `--max-old-space-size` o `--max-heap-size`, a mano o en `NODE_OPTIONS`, V8 usa esa cifra en todo
 * heap nuevo, también el de un hilo, y su tope no se mira: un hilo de 512 MB podía crecer hasta los
 * gigas que se le dieron al proceso. En 0 es «sin cifra». El heap principal ya está armado y no
 * cambia. Se llama antes de crear el hilo y no se deshace (ADR 0231).
 */
export function honorThreadMemoryLimits(): void {
  setFlagsFromString("--max-old-space-size=0");
  setFlagsFromString("--max-heap-size=0");
}
