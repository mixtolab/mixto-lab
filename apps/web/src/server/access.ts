/**
 * Access to a workspace on each request: who the person is (session), whether they are a member of
 * the workspace (actor) and what they can do (`can`). It is read from the database every time, so
 * removing a member cuts their access on the next request.
 *
 * Whoever is not a member gets 404, not 403: that way it is not confirmed that the workspace
 * exists.
 */
import {
  type Actor,
  can,
  createLogger,
  PERMISSIONS,
  type Permission,
  type ResourceFor,
} from "@mixto/core";
import { findActor, noteMemberSeen } from "@mixto/db";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { workspaceHref } from "@/lib/nav";
import { getSession } from "./auth";
import { LOGIN_PATH } from "./auth/paths";
import { getConfig } from "./config";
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
   * Shortcut of `can` for the shell and the screens. A workspace permission is asked over the whole
   * workspace; an object one (queries, connections), over the workspace's set.
   */
  allowed: (permission: Permission) => boolean;
}

/**
 * The workspace with that slug and the person's actor in it, or nothing if the workspace does not
 * exist or the person is not a member. Within one request the database is queried only once.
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
  // Without a session, to sign in; on returning, the person arrives here again.
  if (!current) redirect(`${LOGIN_PATH}?next=${encodeURIComponent(workspaceHref(slug))}`);
  const viewer: Viewer = {
    id: current.user.id,
    name: current.user.name,
    email: current.user.email,
  };
  const membership = await findMembership(slug, viewer.id);
  if (!membership) notFound();
  const { workspace, actor } = membership;
  // A note that fails does not leave anyone outside.
  await noteMemberSeen(getDb(), actor).catch((error: unknown) => {
    createLogger({ level: getConfig().LOG_LEVEL }).warn("access.seen_not_noted", { error });
  });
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
