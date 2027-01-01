"use client";

/**
 * The way from the page editor to where its data is prepared (ADR 0358): what is missing to build a
 * widget is said together with the link to where it is made. Bringing a table is done right there,
 * over the page (ADR 0391); the others open in another tab, so what is being built stays, and on
 * coming back the editor reads the data again. Whoever only uses the data goes to look at it, and
 * asks for what they cannot do (ADR 0393).
 */
import { ExternalLink, Lock, Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { createContext, type ReactNode, useContext } from "react";
import { AskData, type Wanted } from "@/components/data-requests/ask-data";
import { type ModelPlace, modelPath } from "@/lib/model-map/address";
import { workspaceHref } from "@/lib/nav";

export interface DataLinksValue {
  readonly slug: string;
  readonly pageId: string;
  /** Whoever builds the page can look at the tables and the models, and put them in it. */
  readonly canUse: boolean;
  /** They can also make and change them. */
  readonly canQuery: boolean;
  readonly canConnect: boolean;
  /** They went to prepare data: on coming back there may be some. */
  readonly onLeave: () => void;
  /** Brings a table without leaving the page. */
  readonly onBring: () => void;
  /** Asks for it in a window of the page: what it was asked from can close. */
  readonly onAsk: (wanted: Wanted) => void;
}

export const DataLinks = createContext<DataLinksValue | null>(null);

export type DataPlace =
  /** Bringing one. */
  | { readonly kind: "bring" }
  | { readonly kind: "dataset"; readonly id: string }
  | { readonly kind: "connection" }
  | { readonly kind: "model"; readonly id: string; readonly place: ModelPlace | null };

const LINK =
  "inline-flex items-center gap-1 font-emphasis text-foreground underline underline-offset-4";

/** Writing a new measure is changing its model; the rest is also there to be looked at. */
const opens = (to: DataPlace, links: DataLinksValue): boolean => {
  if (to.kind === "connection") return links.canConnect;
  const changes = to.kind === "bring" || (to.kind === "model" && to.place?.kind === "new-measure");
  return changes ? links.canQuery : links.canUse;
};

/** A link to where that is prepared, or nothing if whoever builds the page cannot go in there. */
export function DataLink({
  to,
  children,
  className,
  name,
}: {
  to: DataPlace;
  children: ReactNode;
  /** Its look when it is a button or a drawing, and not one more link in a text. */
  className?: string;
  /** What it is called when it only shows a drawing. */
  name?: string;
}) {
  const t = useTranslations("pages.dataLinks");
  const links = useContext(DataLinks);
  if (links === null || !opens(to, links)) return null;
  const look = className ?? LINK;
  if (to.kind === "bring") {
    return (
      <button type="button" title={name} className={look} onClick={links.onBring}>
        {children}
      </button>
    );
  }
  const path =
    to.kind === "dataset"
      ? `/datasets/${to.id}`
      : to.kind === "connection"
        ? "/connections/new"
        : modelPath(to.id, to.place);
  return (
    <a
      href={workspaceHref(links.slug, path)}
      target="_blank"
      rel="noreferrer"
      title={name}
      onClick={links.onLeave}
      className={look}
    >
      {children}
      {className === undefined ? <ExternalLink aria-hidden className="size-3.5" /> : null}
      <span className="sr-only">
        {name === undefined ? "" : `${name} `}
        {t("newTab")}
      </span>
    </a>
  );
}

/** Brings a table here or, whoever cannot, asks for the data that is missing. */
export function BringLink({
  className = LINK,
  children,
}: {
  className?: string;
  children: string;
}) {
  const t = useTranslations("dataRequests.ask");
  const links = useContext(DataLinks);
  if (links?.canQuery) {
    return (
      <DataLink to={{ kind: "bring" }} className={className}>
        {className === LINK ? null : <Plus aria-hidden className="size-4" />}
        {children}
      </DataLink>
    );
  }
  if (!links?.canUse) return null;
  return (
    <AskData
      slug={links.slug}
      pageId={links.pageId}
      wanted={{ kind: "data" }}
      trigger={
        <button type="button" className={className}>
          <Lock aria-hidden className={className === LINK ? "size-3.5" : "size-4"} />
          {t("data")}
        </button>
      }
    />
  );
}

/** Where something is changed or, whoever cannot change it, how it is asked for. */
export function ChangeLink({
  to,
  wanted,
  className = LINK,
  name,
  onLeave,
  children,
}: {
  to: DataPlace;
  wanted: Wanted;
  /** What it is in closes when they ask: it would be left drawn over the window. */
  onLeave?: () => void;
  className?: string;
  name?: string;
  children: ReactNode;
}) {
  const t = useTranslations("dataRequests.ask");
  const links = useContext(DataLinks);
  if (links?.canQuery) {
    return (
      <DataLink
        to={to}
        {...(className === LINK ? {} : { className })}
        {...(name === undefined ? {} : { name })}
      >
        {children}
      </DataLink>
    );
  }
  if (!links?.canUse) return null;
  if (onLeave !== undefined) {
    return (
      <button
        type="button"
        className={className}
        onClick={() => {
          onLeave();
          links.onAsk(wanted);
        }}
      >
        {t("change")}
      </button>
    );
  }
  return (
    <AskData
      slug={links.slug}
      pageId={links.pageId}
      wanted={wanted}
      trigger={
        <button type="button" className={className}>
          {t("change")}
        </button>
      }
    />
  );
}

/** Why there is nothing to choose, and where it is solved. */
export function NoData({ children, links }: { children: ReactNode; links?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-1.5 text-muted-foreground">
      <p>{children}</p>
      {links}
    </div>
  );
}

/** Without any data to choose: to make some, or whom to ask for it. */
export function NothingPublished() {
  const t = useTranslations("pages.dataLinks");
  const links = useContext(DataLinks);
  const able = links !== null && (links.canUse || links.canConnect);
  return (
    <NoData
      links={
        <>
          <BringLink>{t("newDataset")}</BringLink>
          <DataLink to={{ kind: "connection" }}>{t("connect")}</DataLink>
        </>
      }
    >
      {t(able ? "nothing" : "nothingAsk")}
    </NoData>
  );
}
