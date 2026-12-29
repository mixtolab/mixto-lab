import { setFlagsFromString } from "node:v8";

/**
 * Makes the memory cap of a thread (`resourceLimits`) hold. If the process started with
 * `--max-old-space-size` or `--max-heap-size`, by hand or in `NODE_OPTIONS`, V8 uses that figure in
 * every new heap, also that of a thread, and its cap is not looked at: a 512 MB thread could grow
 * up to the gigabytes given to the process. At 0 it is «no figure». The main heap is already built
 * and does not change. It is called before creating the thread and is not undone (ADR 0231).
 */
export function honorThreadMemoryLimits(): void {
  setFlagsFromString("--max-old-space-size=0");
  setFlagsFromString("--max-heap-size=0");
}
