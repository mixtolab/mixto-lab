"use client";

/**
 * What is done to a page from the list without opening it (ADR 0252): change the name and folder,
 * duplicate it or delete it.
 */
import { PAGE_FOLDER_MAX_LENGTH, PAGE_TITLE_NAME_MAX_LENGTH, type PageIcon } from "@mixto/core";
import { Button, Dialog, Menu, TextField } from "@mixto/ui";
import { Ellipsis } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { type RefObject, useId, useMemo, useRef, useState } from "react";
import { workspaceHref } from "@/lib/nav";
import { createPageClient, type PageApiFailure } from "@/lib/page-editor/client";
import { isRecord } from "@/lib/page-editor/document";
import { duplicatePage } from "@/lib/page-editor/duplicate";
import { IconPicker } from "./icon-picker";

export interface ActionPage {
  id: string;
  name: string;
  folder: string | null;
  icon: PageIcon | null;
  published: boolean;
}

type Action = "rename" | "duplicate" | "delete";

export function PageActions({ slug, page }: { slug: string; page: ActionPage }) {
  const t = useTranslations("pages.list");
  const [action, setAction] = useState<Action | null>(null);
  /** The row button: focus goes back to it, because the menu option no longer exists. */
  const more = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Menu
        trigger={
          <Button ref={more} variant="ghost" icon aria-label={t("more", { name: page.name })}>
            <Ellipsis aria-hidden className="size-4" />
          </Button>
        }
        items={(["rename", "duplicate", "delete"] as const).map((each) => ({
          id: each,
          label: t(each),
          danger: each === "delete",
          onSelect: () => setAction(each),
        }))}
      />
      {action === null ? null : action === "delete" ? (
        <PageDelete slug={slug} page={page} returnFocus={more} onClose={() => setAction(null)} />
      ) : (
        <PageForm
          slug={slug}
          page={page}
          action={action}
          returnFocus={more}
          onClose={() => setAction(null)}
        />
      )}
    </>
  );
}

function PageForm({
  slug,
  page,
  action,
  returnFocus,
  onClose,
}: {
  slug: string;
  page: ActionPage;
  action: "rename" | "duplicate";
  returnFocus: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const t = useTranslations("pages.actions");
  const router = useRouter();
  const client = useMemo(() => createPageClient(slug), [slug]);
  const form = useId();
  const [name, setName] = useState(
    action === "rename" ? page.name : t("copyName", { name: page.name }),
  );
  const [folder, setFolder] = useState(page.folder ?? "");
  const [icon, setIcon] = useState(page.icon);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<PageApiFailure | null>(null);
  /** The name changed, but the published page still has the previous title. */
  const [retitled, setRetitled] = useState(false);
  /** What was seen on starting to change: the server rejects if it is already something else. */
  const [from, setFrom] = useState({ name: page.name, folder: page.folder });
  const nameField = useRef<HTMLInputElement>(null);
  // Rejected for being old, the list is read again: on arriving, the form shows what there is now.
  if (
    action === "rename" &&
    failure?.reason === "stale_page" &&
    (from.name !== page.name || from.folder !== page.folder)
  ) {
    setFrom({ name: page.name, folder: page.folder });
    setName(page.name);
    setFolder(page.folder ?? "");
  }

  /**
   * The list is read on closing, not before: the row could go away with the notice. It happens with
   * the changed title and with a page another person already deleted.
   */
  function close() {
    if (retitled || failure?.code === "not_found") router.refresh();
    onClose();
  }

  const field = fieldOf(failure);
  const problem =
    failure === null || field !== null
      ? null
      : failure.reason === "stale_page"
        ? t("stale")
        : failure.code === "forbidden"
          ? t("forbidden")
          : failure.code === "not_found"
            ? t("gone")
            : t("failed");

  async function submit() {
    setBusy(true);
    setFailure(null);
    const values = { name, folder: folder.trim() === "" ? null : folder, icon };
    if (action === "duplicate") {
      const copy = await duplicatePage(client, page, values);
      if (copy.ok) {
        router.push(workspaceHref(slug, `/pages/${copy.value.id}`));
        return;
      }
      setFailure(copy);
      setBusy(false);
      return;
    }
    const renamed = await client.rename(page.id, { ...values, from });
    setBusy(false);
    if (!renamed.ok) {
      setFailure(renamed);
      if (renamed.reason === "stale_page") router.refresh();
      return;
    }
    if (renamed.value.retitled && page.published) {
      setRetitled(true);
      return;
    }
    router.refresh();
    onClose();
  }

  return (
    <Dialog
      open
      initialFocus={nameField}
      returnFocus={returnFocus}
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
      title={t(action === "rename" ? "renameTitle" : "duplicateTitle")}
      description={action === "duplicate" ? t("duplicateHint") : undefined}
      closeLabel={t("close")}
      footer={
        retitled ? (
          <>
            <Button variant="secondary" onClick={close}>
              {t("close")}
            </Button>
            <Button onClick={() => router.push(workspaceHref(slug, `/pages/${page.id}`))}>
              {t("openEditor")}
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" disabled={busy} onClick={close}>
              {t("cancel")}
            </Button>
            <Button type="submit" form={form} loading={busy} disabled={name.trim() === ""}>
              {action === "rename" ? t(busy ? "saving" : "save") : t(busy ? "creating" : "create")}
            </Button>
          </>
        )
      }
    >
      {retitled ? (
        <p role="status" className="text-body">
          {t("retitled")}
        </p>
      ) : (
        <form
          id={form}
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) void submit();
          }}
        >
          <TextField
            ref={nameField}
            label={t("name")}
            value={name}
            maxLength={PAGE_TITLE_NAME_MAX_LENGTH}
            error={field === "name" ? t("badName") : undefined}
            onChange={(event) => setName(event.target.value)}
          />
          <TextField
            label={t("folder")}
            value={folder}
            maxLength={PAGE_FOLDER_MAX_LENGTH}
            error={field === "folder" ? t("badFolder") : undefined}
            onChange={(event) => setFolder(event.target.value)}
          />
          <IconPicker value={icon} onChange={setIcon} />
          {problem === null ? null : (
            <p role="alert" className="text-body text-danger">
              {problem}
            </p>
          )}
        </form>
      )}
    </Dialog>
  );
}

/**
 * Asks for confirmation before deleting and, once deleted, offers to undo right there. The list is
 * read again on closing: before that, the row is still there and with it this dialog.
 */
function PageDelete({
  slug,
  page,
  returnFocus,
  onClose,
}: {
  slug: string;
  page: ActionPage;
  returnFocus: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const t = useTranslations("pages.actions");
  const router = useRouter();
  const client = useMemo(() => createPageClient(slug), [slug]);
  const [deleted, setDeleted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<PageApiFailure | null>(null);

  function close() {
    if (deleted || failure?.code === "not_found") router.refresh();
    onClose();
  }

  async function run() {
    setBusy(true);
    setFailure(null);
    const done = deleted ? await client.restore(page.id) : await client.remove(page.id);
    setBusy(false);
    if (!done.ok) {
      setFailure(done);
      return;
    }
    if (deleted) {
      router.refresh();
      onClose();
    } else setDeleted(true);
  }

  return (
    <Dialog
      open
      variant="danger"
      returnFocus={returnFocus}
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
      title={t("deleteTitle")}
      closeLabel={t("close")}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={close}>
            {t(deleted ? "close" : "cancel")}
          </Button>
          <Button variant={deleted ? "primary" : "danger"} loading={busy} onClick={run}>
            {deleted ? t("undo") : t(busy ? "deleting" : "delete")}
          </Button>
        </>
      }
    >
      <p role="status" className="text-body">
        {t(deleted ? "deleted" : "deleteHint", { name: page.name })}
      </p>
      {failure === null ? null : (
        <p role="alert" className="text-body text-danger">
          {failure.code === "forbidden"
            ? t(deleted ? "restoreNeedsData" : "forbidden")
            : failure.code === "not_found"
              ? t("gone")
              : t("failed")}
        </p>
      )}
    </Dialog>
  );
}

/** The field the server rejected, if it was one of the two asked for. */
function fieldOf(failure: PageApiFailure | null): "name" | "folder" | null {
  const problems = failure?.details.problems;
  const first: unknown = Array.isArray(problems) ? problems[0] : undefined;
  const field = isRecord(first) ? first.field : undefined;
  return field === "name" || field === "folder" ? field : null;
}
