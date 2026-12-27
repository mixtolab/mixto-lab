/**
 * Pide el código de un componente cuando se usa: el de cada tipo de widget del visor y el de los
 * menús del armazón (ADR 0166). La carga se corta a los `COMPONENT_LOAD_MS`; quien la pidió
 * muestra la falla y puede volver a pedirla.
 */

export const COMPONENT_LOAD_MS = 20_000;

/** Algo que React sabe dibujar: una función, o un componente envuelto (`memo`, `forwardRef`). */
const isComponent = (value: unknown): boolean =>
  typeof value === "function" ||
  (value !== null && typeof value === "object" && "$$typeof" in value);

export interface ComponentLoader<Component> {
  /**
   * El componente del tipo. Una carga en curso se comparte. La que falla no se recuerda: la
   * siguiente vuelve a pedir. La memoria tiene a lo más una entrada por cada carga declarada.
   */
  load(type: string): Promise<Component>;
}

export function createComponentLoader<Component>(
  loaders: Readonly<Record<string, () => Promise<unknown>>>,
  timeoutMs: number = COMPONENT_LOAD_MS,
): ComponentLoader<Component> {
  const cache = new Map<string, Promise<Component>>();
  const start = async (type: string): Promise<Component> => {
    const load = Object.hasOwn(loaders, type) ? loaders[type] : undefined;
    if (!load) throw new Error(`component "${type}": no loader`);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`component "${type}": load timed out`)), timeoutMs);
    });
    try {
      const component = await Promise.race([load(), late]);
      if (!isComponent(component)) throw new Error(`component "${type}": not a component`);
      return component as Component;
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    load(type) {
      let pending = cache.get(type);
      if (!pending) {
        pending = start(type);
        cache.set(type, pending);
        pending.catch(() => {
          if (cache.get(type) === pending) cache.delete(type);
        });
      }
      return pending;
    },
  };
}
