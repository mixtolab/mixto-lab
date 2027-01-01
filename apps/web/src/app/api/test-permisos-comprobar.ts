/**
 * What the per-route permission test checks (ADR 0136), apart from the test so it can also be
 * tested with made-up routes that break each rule (`permisos.test.ts`).
 */
import { brings, PERMISSION_KEYS, type Permission } from "@mixto/core";
import type { Database } from "@mixto/db";
import { localRunsIdle } from "@/server/query-jobs";
import type { HttpMethod, KnownGap, RouteNeed } from "./permisos";
import {
  type Answer,
  buildWorkspace,
  callRoute,
  changedTables,
  type FoundRoute,
  type HarnessState,
  type IdKey,
  type Ids,
  idsUsedBy,
  LOG_TABLES,
  personWith,
  type RouteHandler,
  snapshot,
  VALUE_KEYS,
  type Workspace,
} from "./test-permisos-mundo";
import { type Recipe, type Recipes, recipesOf } from "./test-permisos-recetas";

type Table<T> = Readonly<Record<string, Partial<Record<HttpMethod, T>>>>;

export interface Declarations {
  readonly permissions: Table<RouteNeed>;
  readonly publics: Table<string>;
  readonly recipes: Table<Recipes>;
  readonly gaps: Table<KnownGap>;
}

/** The minimum a reason has to say to count as a reason. */
const MIN_REASON = 20;

/**
 * What a recipe lacks to know whether its response brings something of its workspace. A read
 * (`GET`) and every recipe that names no id say `shows` or, if they show nothing of the workspace's
 * own, why (`showsNothing`). Without that, a list that does not filter would pass green just
 * because the test world does not build what it lists: nobody would have looked.
 */
function showsProblem(method: string, recipe: Recipe): string | null {
  const why = recipe.showsNothing;
  if (recipe.shows !== undefined && why !== undefined) {
    return "su receta dice a la vez que muestra lo de su espacio (shows) y que no (showsNothing)";
  }
  if (why !== undefined && why.trim().length < MIN_REASON) {
    return "su receta dice que no muestra nada de su espacio (showsNothing) sin decir por qué";
  }
  const crossable = idsUsedBy(recipe.call).filter((key) => !VALUE_KEYS.includes(key));
  if ((method === "GET" || crossable.length === 0) && recipe.shows === undefined && !why) {
    return "su receta no dice si la respuesta trae lo de su espacio (shows) ni por qué no (showsNothing)";
  }
  return null;
}

/**
 * What is missing or extra in the declaration: each route and method on disk declared once
 * (workspace or public), each public one with its reason, each workspace route with its permission
 * and recipe, and nothing declared that no longer exists.
 */
export function declarationProblems(routes: readonly FoundRoute[], d: Declarations): string[] {
  const problems: string[] = [];
  const onDisk = new Map(routes.map((r) => [r.route, r]));
  const exported = (route: string, method: string) =>
    onDisk.get(route)?.methods.has(method as HttpMethod) === true;

  for (const { route, methods } of routes) {
    for (const method of methods.keys()) {
      const asWorkspace = d.permissions[route]?.[method];
      const asPublic = d.publics[route]?.[method];
      if (asWorkspace === undefined && asPublic === undefined) {
        problems.push(`${method} /${route}: no está declarada en permisos.ts`);
      }
      if (asWorkspace !== undefined && asPublic !== undefined) {
        problems.push(`${method} /${route}: está a la vez entre las del espacio y las públicas`);
      }
    }
  }
  for (const [route, declared] of Object.entries(d.permissions)) {
    for (const [method, need] of Object.entries(declared)) {
      if (!exported(route, method)) {
        problems.push(`${method} /${route}: está declarada pero la ruta no lo exporta`);
      }
      if (!need || need.anyOf.length === 0 || need.anyOf.some((path) => path.length === 0)) {
        problems.push(`${method} /${route}: no dice qué permiso pide`);
      }
      if (need?.deniedAs && need.deniedAs.why.trim().length < MIN_REASON) {
        problems.push(`${method} /${route}: rechaza con ${need.deniedAs.status} sin decir por qué`);
      }
      const recipes = recipesOf(d.recipes[route]?.[method as HttpMethod]);
      if (recipes.length === 0) {
        problems.push(`${method} /${route}: falta su receta en test-permisos-recetas.ts`);
      }
      for (const form of Object.keys(need?.forms ?? {})) {
        if (!recipes.some((recipe) => recipe.form === form)) {
          problems.push(
            `${method} /${route}: dice qué pide «${form}», y ninguna receta se llama así`,
          );
        }
      }
      for (const recipe of recipes) {
        const missing = showsProblem(method, recipe);
        if (missing) {
          const form = recipe.form ? ` (${recipe.form})` : "";
          problems.push(`${method} /${route}${form}: ${missing}`);
        }
      }
    }
  }
  for (const [route, declared] of Object.entries(d.publics)) {
    if (route.includes("[slug]")) {
      problems.push(`/${route}: es del espacio y no puede ser pública`);
    }
    for (const [method, reason] of Object.entries(declared)) {
      if (!exported(route, method)) {
        problems.push(`${method} /${route}: está declarada pública pero la ruta no lo exporta`);
      }
      if (typeof reason !== "string" || reason.trim().length < MIN_REASON) {
        problems.push(`${method} /${route}: es pública sin su razón`);
      }
    }
  }
  for (const [route, recipes] of Object.entries(d.recipes)) {
    for (const method of Object.keys(recipes)) {
      if (!d.permissions[route]?.[method as HttpMethod]) {
        problems.push(`${method} /${route}: tiene receta pero no está declarada`);
      }
    }
  }
  for (const [route, gaps] of Object.entries(d.gaps)) {
    for (const [method, gap] of Object.entries(gaps)) {
      if (!d.permissions[route]?.[method as HttpMethod]) {
        problems.push(`${method} /${route}: tiene una falla conocida pero no está declarada`);
      }
      if (!gap || gap.problems.length === 0 || gap.issue.trim() === "") {
        problems.push(`${method} /${route}: su falla conocida no dice cuál es ni su issue`);
      }
    }
  }
  return problems;
}

/** The permissions that have to be removed to close all paths: one of each path, in every combination. */
export function closingSets(need: RouteNeed): Permission[][] {
  let sets: Permission[][] = [[]];
  for (const path of need.anyOf) {
    sets = sets.flatMap((set) => path.map((p) => (set.includes(p) ? set : [...set, p])));
  }
  return sets;
}

/** All of them but those, nor the ones that bring one of those (ADR 0393). */
const allBut = (removed: readonly Permission[]): Permission[] =>
  PERMISSION_KEYS.filter((p) => !removed.some((one) => brings(p, one)));

const is2xx = (status: number) => status >= 200 && status < 300;

/**
 * Each combination of ids crossed with those of the other workspace: one at a time (the own parent
 * does not cover the foreign child), several (two foreign children that match each other do not
 * pass for having the own parent) and all together (an own child that does not match the foreign
 * parent does not cover the parent).
 */
export function crossingsOf(keys: readonly IdKey[]): { keys: IdKey[]; name: string }[] {
  const sets: IdKey[][] = [];
  for (let mask = 1; mask < 2 ** keys.length; mask += 1) {
    sets.push(keys.filter((_key, index) => Math.floor(mask / 2 ** index) % 2 === 1));
  }
  return sets
    .sort((a, b) => a.length - b.length)
    .map((set) => ({
      keys: set,
      name: set.length > 1 && set.length === keys.length ? "todos los ids" : set.join(" y "),
    }));
}

/**
 * What cannot come out of a response: the placeholders of the other workspace and its ids that were not
 * sent.
 */
function leaks(answer: Answer, from: Workspace, sent: Ids | null): string[] {
  const idsOf = (ids: Ids) =>
    Object.entries(ids).flatMap(([key, id]) => (VALUE_KEYS.some((v) => v === key) ? [] : [id]));
  const sentValues = new Set(sent ? idsOf(sent) : []);
  const secrets = [...from.marks, ...idsOf(from.ids).filter((id) => !sentValues.has(id))];
  return secrets.filter((secret) => answer.text.includes(secret));
}

const brief = (answer: Answer) => `${answer.status} ${answer.text.slice(0, 240)}`;

export interface CheckTarget {
  readonly route: string;
  readonly method: HttpMethod;
  readonly handler: RouteHandler;
  readonly need: RouteNeed;
  readonly recipe: Recipe;
}

/**
 * Really calls a route in each case and returns what does not comply, in words: which route, which
 * case and what it answered. It builds its own world (two workspaces with what the recipe names and
 * the people of each case): it does not depend on another test or on order.
 */
export async function checkRoute(
  db: Database,
  state: HarnessState,
  target: CheckTarget,
): Promise<string[]> {
  const { route, method, handler, need, recipe } = target;
  const label = `${method} /${route}${recipe.form ? ` (${recipe.form})` : ""}`;
  const used: IdKey[] = idsUsedBy(recipe.call);
  const needs = [...used, ...(recipe.world ?? [])];
  const home = await buildWorkspace(db, needs);
  const other = await buildWorkspace(db, needs);
  const without = await Promise.all(
    closingSets(need).map(async (removed) => ({
      removed,
      person: await personWith(db, state, home, allBut(removed), used),
    })),
  );
  const only = await Promise.all(
    need.anyOf.map(async (path) => ({
      path,
      person: await personWith(db, state, home, path, used),
    })),
  );
  const problems: string[] = [];
  const as = async (userId: string | null, slug: string, ids: Ids): Promise<Answer> => {
    state.userId = userId;
    try {
      return await callRoute(handler, route, method, slug, recipe.call(ids));
    } finally {
      state.userId = null;
    }
  };
  const expectOk = (who: string, answer: Answer, space: Workspace, owner: boolean) => {
    if (answer.status !== recipe.ok) {
      problems.push(`${label}: ${who} recibe ${brief(answer)}, no ${recipe.ok}`);
    } else if (recipe.done && !recipe.done(answer.text)) {
      problems.push(`${label}: ${who} recibe ${recipe.ok} pero no termina bien: ${brief(answer)}`);
    } else if (
      (recipe.shows === "always" || (recipe.shows === "owner" && owner)) &&
      !space.marks.some((mark) => answer.text.includes(mark))
    ) {
      problems.push(
        `${label}: ${who} recibe ${recipe.ok} sin nada de su espacio: ${brief(answer)}`,
      );
    }
  };

  // What keeps running in the process (long queries) finishes before looking at what is saved.
  await localRunsIdle();
  const before = await snapshot(db, home.workspaceId);

  const anonymous = await as(null, home.slug, home.ids);
  if (anonymous.status !== 401) {
    problems.push(`${label}: sin sesión responde ${brief(anonymous)}, no 401`);
  }
  for (const leak of leaks(anonymous, home, home.ids)) {
    problems.push(`${label}: sin sesión deja ver "${leak}"`);
  }

  const outsider = await as(other.owner.userId, home.slug, home.ids);
  if (outsider.status !== 404) {
    problems.push(`${label}: una persona de otro espacio recibe ${brief(outsider)}, no 404`);
  }
  for (const leak of leaks(outsider, home, home.ids)) {
    problems.push(`${label}: una persona de otro espacio ve "${leak}"`);
  }

  // The ids are crossed in every combination: one at a time, several and all together.
  const crossable = used.filter((k) => !VALUE_KEYS.includes(k));
  for (const { keys, name } of crossingsOf(crossable)) {
    const crossed: Ids = { ...other.ids, ...Object.fromEntries(keys.map((k) => [k, home.ids[k]])) };
    const answer = await as(other.owner.userId, other.slug, crossed);
    if (is2xx(answer.status) && !keys.every((k) => recipe.filters?.includes(k))) {
      problems.push(
        `${label}: con ${name} de otro espacio responde ${brief(answer)}: no filtra por el espacio`,
      );
    }
    for (const leak of leaks(answer, home, crossed)) {
      problems.push(`${label}: con ${name} de otro espacio deja ver "${leak}"`);
    }
  }

  const denied = need.deniedAs?.status ?? 403;
  for (const { removed, person } of without) {
    const answer = await as(person.actor.userId, home.slug, person.ids);
    if (answer.status !== denied) {
      problems.push(
        `${label}: sin ${removed.join(" ni ")} responde ${brief(answer)}, no ${denied}`,
      );
    }
    for (const leak of home.marks.filter((mark) => answer.text.includes(mark))) {
      problems.push(`${label}: sin ${removed.join(" ni ")} deja ver "${leak}"`);
    }
  }

  await localRunsIdle();
  const afterRejected = await snapshot(db, home.workspaceId);
  const changed = changedTables(before, afterRejected, LOG_TABLES);
  if (changed.length > 0) {
    problems.push(`${label}: un pedido rechazado cambió lo guardado (${changed.join(", ")})`);
  }

  // In their workspace, the person of the other one receives what the recipe says (so the rejection
  // with the crossed id came from the cross) and nothing from this one.
  const own = await as(other.owner.userId, other.slug, other.ids);
  expectOk("la dueña en su propio espacio", own, other, true);
  for (const leak of leaks(own, home, null)) {
    problems.push(`${label}: en otro espacio deja ver "${leak}"`);
  }
  // And it touches nothing of this one: a write that does not filter by the workspace may name no
  // id, so it does not go through the cross. Here neither the audit nor the history is spared: what
  // is done in one workspace notes nothing in another.
  await localRunsIdle();
  const touched = changedTables(afterRejected, await snapshot(db, home.workspaceId));
  if (touched.length > 0) {
    problems.push(
      `${label}: un pedido en otro espacio cambió lo guardado de este (${touched.join(", ")}): no filtra por el espacio`,
    );
  }

  for (const { path, person } of only) {
    const answer = await as(person.actor.userId, home.slug, person.ids);
    expectOk(`con solo ${path.join(" y ")}`, answer, home, false);
  }
  return problems;
}
