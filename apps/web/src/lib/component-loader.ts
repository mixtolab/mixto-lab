/**
 * Asks for the code of a component when it is used: that of each widget type of the viewer and that
 * of the shell menus (ADR 0166). The load is cut at `COMPONENT_LOAD_MS`; whoever asked for it shows
 * the failure and can ask for it again.
 */

export const COMPONENT_LOAD_MS = 20_000;

/** Something React knows how to draw: a function, or a wrapped component (`memo`, `forwardRef`). */
const isComponent = (value: unknown): boolean =>
  typeof value === "function" ||
  (value !== null && typeof value === "object" && "$$typeof" in value);

export interface ComponentLoader<Component> {
  /**
   * The component of the type. A load in progress is shared. One that fails is not remembered: the
   * next one asks again. The memory has at most one entry per declared load.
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
