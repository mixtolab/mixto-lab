/**
 * Acceso a un espacio de trabajo en cada petición: quién es la persona (sesión), si es miembro
 * del espacio (actor) y qué puede hacer (`can`). Se lee de la base cada vez, así que quitar a un
 * miembro corta su acceso en la petición siguiente.
 *
 * A quien no es miembro se le responde 404, no 403: así no se confirma que el espacio existe.
 */
import { type Actor, can, PERMISSIONS, type Permission, type ResourceFor } from "@mixto/core";
import { findActor } from "@mixto/db";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { workspaceHref } from "@/lib/nav";
import { getSession } from "./auth";
import { LOGIN_PATH } from "./auth/paths";
import { getDb } from "./db";
import { findWorkspaceBySlug, type WorkspaceRow } from "./workspaces";

export interface Viewer {
  id: string;
  name: string;
  email: string;
}

export interface WorkspaceContext {
  workspace: WorkspaceRow;
  viewer: Viewer;
  actor: Actor;
  /**
   * Atajo de `can` para el armazón y las pantallas. Un permiso del espacio se pregunta sobre el
   * espacio completo; uno de un objeto (consultas, conexiones), sobre el conjunto del espacio.
   */
  allowed: (permission: Permission) => boolean;
}

/**
 * El espacio con ese slug y el actor de la persona en él, o nada si el espacio no existe o la
 * persona no es miembro. Dentro de una misma petición la base se consulta una sola vez.
 */
export const findMembership = cache(
  async (
    slug: string,
    userId: string,
  ): Promise<{ workspace: WorkspaceRow; actor: Actor } | null> => {
    const db = getDb();
    const workspace = await findWorkspaceBySlug(db, slug);
    if (!workspace) return null;
    const actor = await findActor(db, { userId, workspaceId: workspace.id });
    return actor ? { workspace, actor } : null;
  },
);

export const getWorkspaceContext = cache(async (slug: string): Promise<WorkspaceContext> => {
  const current = await getSession();
  // Sin sesión, a entrar; al volver, la persona llega aquí de nuevo.
  if (!current) redirect(`${LOGIN_PATH}?next=${encodeURIComponent(workspaceHref(slug))}`);
  const viewer: Viewer = {
    id: current.user.id,
    name: current.user.name,
    email: current.user.email,
  };
  const membership = await findMembership(slug, viewer.id);
  if (!membership) notFound();
  const { workspace, actor } = membership;
  return {
    workspace,
    viewer,
    actor,
    allowed: (permission) =>
      can(actor, permission, {
        type: PERMISSIONS[permission].on,
        workspaceId: workspace.id,
      } as ResourceFor<typeof permission>),
  };
});
