"use client";

/**
 * Las variables de la página en la dirección web y lo que hay que decir de ellas (ADR 0178).
 *
 * Al abrir, la dirección se completa con todas las variables, sin recargar: lo que se copia de la
 * barra del navegador reproduce lo que se ve. Cambiar una variable es navegar a la dirección con el
 * valor nuevo, así el botón de atrás vuelve al anterior. El servidor arma la página de nuevo con lo
 * que dice la dirección. Los controles que eligen un valor son de la tarea 17: usan `change`.
 */
import type { PageVariableValue } from "@mixto/core";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useState } from "react";
import { buttonSecondary } from "@/components/forms/classes";
import type { ViewPage, ViewVariable } from "@/lib/viewer/model";
import { createPendingValues } from "@/lib/viewer/pending-values";
import { createPreferenceSaver, sendPreference } from "@/lib/viewer/preference-saver";
import {
  changeSearch,
  isVariableParam,
  type PassValue,
  passSearch,
  sameValue,
  variableSearch,
} from "@/lib/viewer/variables-url";

export interface VariableUrl {
  /** Las variables cuyo valor no cabe en la dirección. */
  readonly omitted: readonly string[];
  /** Las que no se pudieron cambiar porque su valor nuevo no cabe. */
  readonly blocked: readonly string[];
  /** Si lo último elegido no se pudo recordar. */
  readonly notSaved: boolean;
  /** Si la última página que se quiso abrir no se abrió: no está, o su dirección no cabe. */
  readonly notOpened: boolean;
  /**
   * La persona elige estos valores: navega a la página con ellos y recuerda los de las variables
   * que se recuerdan. No cambia nada si alguno no cabe en la dirección.
   */
  change(changes: ReadonlyMap<string, PageVariableValue>): void;
  /**
   * Lo que hace un evento de un widget (ADR 0195): elige unos valores y vuelve otras variables al
   * valor de la página, en una sola navegación. Las que vuelven dejan de recordarse.
   */
  apply(changes: ReadonlyMap<string, PageVariableValue>, back: readonly string[]): void;
  /** Abre otra página del espacio con estos valores. `slug` es `null` si la página no está. */
  open(slug: string | null, pass: ReadonlyMap<string, PassValue>): void;
  /**
   * Las variables con lo último que la persona eligió, aunque el servidor todavía no haya dibujado
   * la página con eso (`pending-values.ts`). Un evento se resuelve sobre esto, no sobre lo que se ve.
   */
  latest(): readonly ViewVariable[];
  /** Vuelve todo al valor de la página y deja de recordar lo que la persona eligió. */
  reset(): void;
}

export function useVariableUrl(
  page: ViewPage,
  /** Donde se recuerda lo elegido; `null` (la vista previa del editor): no se recuerda. */
  stateUrl: string | null,
  /**
   * La vista previa del editor la da: ahí viven las otras páginas, y se abren en otra pestaña. Sin
   * ella, al lado de la dirección actual y en esta misma.
   */
  pagesPath?: string,
): VariableUrl {
  const router = useRouter();
  const pathname = usePathname();
  const [omitted, setOmitted] = useState<readonly string[]>([]);
  const [blocked, setBlocked] = useState<readonly string[]>([]);
  const [notSaved, setNotSaved] = useState(false);
  const [notOpened, setNotOpened] = useState(false);
  const [pending] = useState(createPendingValues);
  const saver = useMemo(
    () =>
      createPreferenceSaver(
        stateUrl === null ? async () => true : sendPreference(stateUrl, page.versionId),
        (saved) => setNotSaved(!saved),
      ),
    [stateUrl, page.versionId],
  );

  // Cada página nueva del servidor trae su propio `page.variables`: este efecto corre una vez por
  // página que llega.
  useEffect(() => {
    const current = window.location.search;
    // Lo pendiente se suelta solo si esta es la página de la última navegación: la de una anterior
    // que llegue antes no lo pisa. Va antes de tocar la dirección, con la que el servidor dibujó.
    pending.rendered(current);
    // Sin variables, ni en la página ni en la dirección, la dirección no se toca.
    const named = [...new URLSearchParams(current).keys()].some(isVariableParam);
    if (page.variables.length === 0 && !named) return;
    const canonical = variableSearch(page.variables, current);
    setOmitted(canonical.omitted);
    setBlocked([]);
    if (canonical.search === current) return;
    let stale = false;
    // Next intercepta `history.replaceState` en un efecto del enrutador, que es padre de este. Si
    // los dos se montan en el mismo pintado, este corre antes: la llamada borraría el estado que
    // Next guarda en esa entrada, y el botón de atrás no haría nada al volver a ella. Hoy el visor
    // se hidrata después, por el `Suspense` de `loading.tsx`; la microtarea hace que no dependa de
    // eso, porque React corre seguidos todos los efectos de un pintado (ADR 0178).
    queueMicrotask(() => {
      if (stale || window.location.search !== current) return;
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${canonical.search}${window.location.hash}`,
      );
    });
    return () => {
      stale = true;
    };
  }, [page.variables, pending]);

  // Atrás y adelante mandan la entrada del historial, no lo pendiente.
  useEffect(() => {
    const forget = () => pending.forget();
    window.addEventListener("popstate", forget);
    return () => window.removeEventListener("popstate", forget);
  }, [pending]);

  const latest = useCallback(() => pending.over(page.variables), [page.variables, pending]);

  /**
   * Navega a la página con estos valores; `false` si no caben en la dirección. No deja crecer: un
   * cambio que sacaría de la dirección a otra variable tampoco se aplica (`changeSearch`).
   */
  const go = useCallback(
    (changes: ReadonlyMap<string, PageVariableValue>): boolean => {
      const now = latest();
      const target = changeSearch(now, changes, window.location.search);
      setBlocked(target.ok ? [] : [...changes.keys()].sort());
      setNotOpened(false);
      if (!target.ok) return false;
      const values = new Map(now.map((v) => [v.name, v.value]));
      for (const [name, value] of changes) values.set(name, value);
      pending.navigated(target.search, values);
      router.push(`${pathname}${target.search}`, { scroll: false });
      return true;
    },
    [latest, pending, pathname, router],
  );

  const apply = useCallback(
    (changes: ReadonlyMap<string, PageVariableValue>, back: readonly string[]) => {
      const now = latest();
      const wanted = new Map(changes);
      for (const v of now) if (back.includes(v.name)) wanted.set(v.name, v.default);
      const moved = new Map(
        [...wanted].filter(([name, value]) =>
          now.some((v) => v.name === name && !sameValue(v.value, value)),
        ),
      );
      if (moved.size > 0 && !go(moved)) return;
      const remembered = (name: string) =>
        page.variables.some((v) => v.name === name && v.remember);
      const kept = [...changes].filter(([name]) => remembered(name));
      const forget = back.filter(remembered);
      if (kept.length > 0 || forget.length > 0) {
        saver.save({ changes: Object.fromEntries(kept), forget });
      }
    },
    [go, saver, page.variables, latest],
  );

  const change = useCallback(
    (changes: ReadonlyMap<string, PageVariableValue>) => apply(changes, []),
    [apply],
  );

  const open = useCallback(
    (slug: string | null, pass: ReadonlyMap<string, PassValue>) => {
      const target = slug === null ? null : passSearch(pass);
      setNotOpened(!target?.ok);
      if (slug === null || !target?.ok) return;
      // Desde la vista previa del editor se abre en otra pestaña: irse de esta perdería lo escrito.
      if (pagesPath !== undefined) {
        window.open(
          `${pagesPath}${encodeURIComponent(slug)}${target.search}`,
          "_blank",
          "noopener",
        );
        return;
      }
      // La otra página vive al lado de esta: mismo espacio, otro nombre al final.
      const base = pathname.slice(0, pathname.lastIndexOf("/") + 1);
      router.push(`${base}${encodeURIComponent(slug)}${target.search}`);
    },
    [pathname, pagesPath, router],
  );

  const reset = useCallback(() => {
    // Los valores de la página caben siempre: en el peor caso viajan como «el de la página».
    if (!go(new Map(page.variables.map((v) => [v.name, v.default])))) return;
    saver.save({
      changes: {},
      forget: page.variables.filter((v) => v.remember).map((v) => v.name),
    });
  }, [go, saver, page.variables]);

  return { omitted, blocked, notSaved, notOpened, change, apply, open, reset, latest };
}

/** Los avisos sobre las variables y la vuelta a los valores de la página. */
export function VariableBar({ page, url }: { page: ViewPage; url: VariableUrl }) {
  const t = useTranslations("viewer.variables");
  const labels = (names: readonly string[]) =>
    names.map((name) => page.variables.find((v) => v.name === name)?.label ?? name).join(", ");
  const notices = [
    page.rejected.length > 0 ? t("rejected", { names: page.rejected.join(", ") }) : null,
    page.unknownVariables ? t("unknown") : null,
    url.omitted.length > 0 ? t("omitted", { names: labels(url.omitted) }) : null,
    url.blocked.length > 0 ? t("blocked", { names: labels(url.blocked) }) : null,
    url.notSaved ? t("notSaved") : null,
    url.notOpened ? t("notOpened") : null,
  ].filter((text) => text !== null);
  const changed = page.variables.filter((v) => !sameValue(v.value, v.default));
  if (notices.length === 0 && changed.length === 0) return null;
  return (
    <div data-mx-variables="" className="flex flex-wrap items-center gap-3">
      {notices.length === 0 ? null : (
        <div
          role="status"
          className="flex w-full flex-col gap-1 rounded-theme border bg-muted p-card"
        >
          {notices.map((text) => (
            <p key={text}>{text}</p>
          ))}
        </div>
      )}
      {changed.length === 0 ? null : (
        <button type="button" className={buttonSecondary} onClick={url.reset}>
          {t("reset")}
        </button>
      )}
    </div>
  );
}
