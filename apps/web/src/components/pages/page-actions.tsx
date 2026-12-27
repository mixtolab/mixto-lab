"use client";

/**
 * Lo que se le hace a una página desde la lista sin abrirla (ADR 0252): cambiar el nombre y la
 * carpeta, duplicarla o borrarla.
 */
import { PAGE_FOLDER_MAX_LENGTH, PAGE_TITLE_NAME_MAX_LENGTH } from "@mixto/core";
import { Button, Dialog, Menu, TextField } from "@mixto/ui";
import { Ellipsis } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { type RefObject, useId, useMemo, useRef, useState } from "react";
import { workspaceHref } from "@/lib/nav";
import { createPageClient, type PageApiFailure } from "@/lib/page-editor/client";
import { isRecord } from "@/lib/page-editor/document";
import { duplicatePage } from "@/lib/page-editor/duplicate";

export interface ActionPage {
  id: string;
  name: string;
  folder: string | null;
  published: boolean;
}

type Action = "rename" | "duplicate" | "delete";

export function PageActions({ slug, page }: { slug: string; page: ActionPage }) {
  const t = useTranslations("pages.list");
  const [action, setAction] = useState<Action | null>(null);
  /** El botón de la fila: a él vuelve el foco, porque la opción del menú ya no existe. */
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
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<PageApiFailure | null>(null);
  /** El nombre cambió, pero la página publicada sigue con el título de antes. */
  const [retitled, setRetitled] = useState(false);
  /** Lo que se veía al empezar a cambiar: el servidor rechaza si ya es otra cosa. */
  const [from, setFrom] = useState({ name: page.name, folder: page.folder });
  const nameField = useRef<HTMLInputElement>(null);
  // Rechazado por viejo, la lista se vuelve a leer: al llegar, el formulario muestra lo de ahora.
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
   * La lista se lee al cerrar, no antes: la fila podría irse con el aviso. Pasa con el título
   * cambiado y con una página que ya borró otra persona.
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
    const values = { name, folder: folder.trim() === "" ? null : folder };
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
 * Pide confirmación antes de borrar y, borrada, ofrece deshacer ahí mismo. La lista se vuelve a
 * leer al cerrar: antes, la fila sigue y con ella este diálogo.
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

/** El campo que el servidor rechazó, si fue uno de los dos que se piden. */
function fieldOf(failure: PageApiFailure | null): "name" | "folder" | null {
  const problems = failure?.details.problems;
  const first: unknown = Array.isArray(problems) ? problems[0] : undefined;
  const field = isRecord(first) ? first.field : undefined;
  return field === "name" || field === "folder" ? field : null;
}
