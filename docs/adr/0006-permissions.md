# 0006. Permissions: roles as lists and a single question

Phase and task: F0 · 7

Date: 2026-11-17. Status: approved by the team on 2026-11-17, with the four proposals (a
one-time contract).

## Decision

Every access is decided with a single question, `can(actor, permiso, recurso)`, which lives in
`@mixto/core` (`permissions.ts`). Routes, the interface, scheduled tasks and the agent all use it the
same way. It does not read the database: it is given the facts and answers yes or no.

- **Permission.** A key in the `PERMISSIONS` catalog, of the form `objeto.verbo`. Each permission
  declares which type of resource it applies to. F0 brings eleven, one per row of the matrix.
- **Role.** A key plus a list of individual permissions. Only the key is saved in `member.role`. The
  four factory ones (`owner`, `admin`, `editor`, `viewer`) are lists written out in full, not a
  hierarchy, and cannot be edited.
- **Actor.** A person inside a space, with the permissions of their role. It is built with
  `actorFromMember` (or `findActor` in `@mixto/db`, which reads it from the database on each request).
  Someone who is not a member has no actor.
- **Resource.** The whole space, or an object inside a space (page, query, connection). It carries the
  space of the saved object, never the one the request claims.

## F0 matrix

| Action                                   | Permission            | Owner | Administrator | Editor | Reader |
| ---------------------------------------- | --------------------- | ----- | ------------- | ------ | ------ |
| View published pages they have access to | `page.view`           | Yes   | Yes           | Yes    | Yes    |
| Use the agent                            | `agent.use`           | Yes   | Yes           | Yes    | Yes    |
| Create and edit pages                    | `page.edit`           | Yes   | Yes           | Yes    | No     |
| Create and edit saved queries            | `query.edit`          | Yes   | Yes           | Yes    | No     |
| Create and edit connections              | `connection.manage`   | Yes   | Yes           | No     | No     |
| Edit theme and navigation                | `appearance.edit`     | Yes   | Yes           | No     | No     |
| Configure the agent                      | `agent.configure`     | Yes   | Yes           | No     | No     |
| Invite, change roles and remove members  | `member.manage`       | Yes   | Yes           | No     | No     |
| View audit and usage                     | `audit.view`          | Yes   | Yes           | No     | No     |
| Change workspace settings                | `workspace.configure` | Yes   | Yes           | No     | No     |
| Transfer ownership or delete the space   | `workspace.own`       | Yes   | No            | No     | No     |

The 44 cells have their test in `permissions.matrix.test.ts`. The test's matrix is
written by hand, apart from the code's lists: changing a role without changing the matrix fails.

## Rules that do not change

1. **Closed by default.** Unknown role, unknown permission, resource of the wrong type, resource without
   a space or incomplete actor: the answer is no.
2. **Never across spaces.** An actor can only do something on resources of their own space.
3. **Ask with `can`, never by role.** No code compares `role` or reads the actor's list of permissions.
   That way the scope of a permission can be refined later without touching the callers.
4. **There is no system actor.** A scheduled task or the agent asks with a person's actor (its owner, or
   whoever is asking).
5. **Nobody grants a permission they do not have.** The role being granted cannot include more than the
   granter's. That is why only an owner can name another owner.
6. **There is always an owner left.** Removing or demoting the last one is rejected.

Rules 5 and 6 are in `decideMemberChange`, which decides on invitations, role changes and removals.
`assignableRoles` returns the roles a person can grant, for the selector.

Rule 1 also applies to the data of a member change: if the affected person or their current role is
missing, the change is denied (`unknown_change`). The permission catalog and the factory roles are fixed
at runtime: no code adds or changes anything in them.

## Proposals (they were not asked for, approved)

- **Nobody changes or removes someone who has more permissions than they do.** An administrator cannot
  remove or demote an owner. Without this, with two owners an administrator could take one out.
- **The database also protects the last owner** (migration `0004`). It rejects removing or demoting the
  last one, including when the person is deleted, and serializes two simultaneous changes. Deleting the
  whole space is still allowed. This follows ADR 0004: what matters is enforced by the database as well
  as by the code. It holds at any isolation level: with `REPEATABLE READ` or `SERIALIZABLE`, the second
  of two simultaneous changes fails with a serialization error instead of going through, and the
  requester can retry.
- **A space can have several owners.** Transferring ownership means naming another owner and then, if
  desired, lowering your own role.
- **A custom role never includes more than the administrator's**, even if it was saved wrongly: anything
  extra is discarded when it is read, as is a permission the installed version does not know.

## How it grows without breaking

- **A new permission** (F1 onwards): it is added to the catalog and to the factory roles that include
  it, and its row is added to the matrix. The tests require that the matrix cover the whole catalog.
- **Access per page, per person and group** (F3): who has access is added to the page resource as a
  required field, so that the compiler forces every call to provide it, and the actor gains its groups.
  The signature of `can` does not change.
- **Custom roles and permissions limited to folders or pages** (F4): the saved roles are passed to
  `actorFromMember`. Once saved roles exist, a permission key is never renamed or reused; until then
  keys can be split (for example, separating inviting from removing).
- **Links and keys** (F6b): they are other forms of actor, built in the same place.
- **Rows and columns** (F4): they do not go through `can`. The query engine applies them.
- **Installation actions** (creating spaces, F6): they are outside this contract, which is per space.
  This will be decided when we get there.

## For the tasks that follow

- Task 9: use `findActor`, `decideMemberChange` and `countOwners`. When transferring ownership, name the
  new owner first and then demote the previous one. An invitation stores the role checked when it was
  created; if the inviter loses that permission before it is accepted, it is best to cancel the
  invitation or check again on acceptance.
- Routes: `assertCan` throws `forbidden` with the reason in `details.reason`.
- Interface: the actor is a plain object and can be passed from the server to the browser to show
  or hide sections with `can`. The server always asks again.
