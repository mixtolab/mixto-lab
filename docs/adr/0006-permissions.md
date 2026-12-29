# 0006. Permissions: roles as lists and a single question

Date: 2026-11-17. Status: approved by the team on 2026-11-17, with the four proposals (a
one-time contract).

## Decision

Every access is decided with a single question, `can(actor, permiso, recurso)`, which lives in
`@mixto/core` (`permissions.ts`). Routes, the interface, scheduled tasks and
the agent use it alike. It does not read the database: it receives the facts and answers yes or no.

- **Permission.** A key of the `PERMISSIONS` catalog, with the form `objeto.verbo`. Each permission
  declares about which type of resource it is asked. F0 brings eleven, one per row of the matrix.
- **Role.** A key plus a list of loose permissions. Only the key is saved in `member.role`.
  The four factory ones (`owner`, `admin`, `editor`, `viewer`) are lists written in full, not
  a ladder, and are not edited.
- **Actor.** A person inside a space, with the permissions of their role. It is built with
  `actorFromMember` (or `findActor` in `@mixto/db`, which reads it from the database on each request).
  Whoever is not a member has no actor.
- **Resource.** The whole space, or an object inside a space (page, query,
  connection). It carries the space of the saved object, never the one the request says.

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

1. **Closed by default.** Unknown role, unknown permission, resource of another type, resource
   without space or incomplete actor: the answer is no.
2. **Never between spaces.** An actor can only do something on resources of their own space.
3. **It is asked with `can`, not by the role.** No code compares `role` or reads the actor's
   permission list. That way a permission's scope can be refined later without touching whoever
   asks.
4. **There is no system actor.** A scheduled task or the agent ask with a person's
   actor (their owner, or whoever asks).
5. **Nobody gives a permission they do not have.** The role handed over cannot bring more than that of
   whoever hands it over. That is why only an owner names another owner.
6. **There is always an owner left.** Removing or demoting the last one is rejected.

Rules 5 and 6 are in `decideMemberChange`, which decides inviting, changing a role and removing
someone. `assignableRoles` delivers the roles a person can give, for the selector.

Rule 1 also holds for the data of a member change: if the person acted on does not come,
or their role of today, the change is denied (`unknown_change`). The permission catalog
and the factory roles are fixed at runtime: no code adds or changes anything in them.

## Proposals (they were not asked for, approved)

- **Nobody changes or removes someone who has more permissions than them.** An administrator cannot remove
  or demote an owner. Without this, with two owners an administrator could take out
  one.
- **The database also looks after the last owner** (migration `0004`). It rejects removing or demoting
  the last one, also if the person is deleted, and lines up two simultaneous changes. Deleting the
  whole space is indeed allowed. It follows the line of ADR 0004: what matters is enforced by the
  database besides the code. It holds with any isolation level: with `REPEATABLE READ` or
  `SERIALIZABLE`, the second of two simultaneous changes fails with a serialization error instead
  of passing, and whoever asked can repeat it.
- **A space can have several owners.** Transferring ownership is naming another
  owner and, if wanted, lowering one's role afterwards.
- **A custom role never brings more than the administrator**, even if badly saved: what is extra
  is discarded on reading it, the same as a permission the installed version does not know.

## How it grows without breaking

- **A new permission** (F1 onwards): it is added to the catalog and to the factory roles that
  bring it, and its row is added to the matrix. The tests require that the matrix cover the whole catalog.
- **Access per page, per person and group** (F3): the datum of who gets in is added to the page
  resource as mandatory, so that the compiler forces each call to deliver it, and the
  actor adds their groups. The signature of `can` does not change.
- **Custom roles and permissions bounded to folders or pages** (F4): the saved roles are
  passed to `actorFromMember`. Once saved roles exist, a permission key is not
  renamed or reused; until then they can be split (for example, separating inviting from
  removing).
- **Links and keys** (F6b): they are other forms of actor, built in the same place.
- **Rows and columns** (F4): they do not go through `can`. The query engine applies them.
- **Installation actions** (creating spaces, F6): they are outside this contract, which is per
  space. It is decided on getting there.

## For the tasks that follow

- Task 9: use `findActor`, `decideMemberChange` and `countOwners`. On transferring ownership,
  first the new owner is named and then the previous one is lowered. An invitation saves the
  role checked on creating it; if whoever invited loses the permission before it is accepted,
  it is advisable to annul it or check again on accepting.
- Routes: `assertCan` throws `forbidden` with the reason in `details.reason`.
- Interface: the actor is a plain object and can be passed from the server to the browser to show
  or hide sections with `can`. The server always asks again.
