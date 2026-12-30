"use client";

/**
 * The live catalog of the base pieces (ADR 0161). It is built from `UI_CATALOG`, the same list the
 * tests look at: the variants and states come from there, and `DEMOS` has to bring a sample per
 * component (its type demands it). It is drawn in the person's mode: that way the dialogs and
 * menus, which are mounted outside the screen, come out with the same colors. The data are made up.
 */
import {
  BADGE_TONES,
  Badge,
  BUTTON_VARIANTS,
  Button,
  CARD_VARIANTS,
  Card,
  Checkbox,
  ChoiceMenu,
  DATA_STATES,
  DateInput,
  DELTA_DIRECTIONS,
  DELTA_GOOD_WHEN,
  DeltaBadge,
  type DeltaDirection,
  Dialog,
  DialogClose,
  Glyph,
  Icon,
  Menu,
  NOTICE_TONES,
  Notice,
  Pagination,
  Popover,
  SearchField,
  Select,
  SHEET_SIDES,
  Sheet,
  SKELETON_SHAPES,
  Skeleton,
  type SortDirection,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TextArea,
  TextField,
  Tooltip,
  type UI_CATALOG,
  UI_COMPONENT_IDS,
  type UiComponentId,
} from "@mixto/ui";
import { X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { type ComponentType, type ReactNode, useId, useState } from "react";
import { AppDataState } from "@/components/states/app-data-state";
import { useAppFormat } from "@/lib/use-format";

/** A labeled sample. `data-variant` and `data-state` are what the tests look for. */
function Spec({
  variant,
  state,
  wide,
  children,
}: {
  variant?: (typeof UI_CATALOG)[UiComponentId]["variants"][number] | undefined;
  state?: (typeof UI_CATALOG)[UiComponentId]["states"][number] | undefined;
  wide?: boolean;
  children: ReactNode;
}) {
  const t = useTranslations("uiCatalog");
  const labels = [
    variant ? t(`variants.${variant}`) : null,
    state ? t(`states.${state}`) : null,
  ].filter(Boolean);
  return (
    <div
      data-variant={variant}
      data-state={state}
      className={`flex min-w-0 flex-col items-start gap-2 ${wide ? "col-span-full" : ""}`}
    >
      <span className="text-caption text-muted-foreground">{labels.join(" · ")}</span>
      {children}
    </div>
  );
}

function ButtonDemo() {
  const t = useTranslations("uiCatalog.sample");
  const [count, setCount] = useState(0);
  const act = () => setCount((n) => n + 1);
  return (
    <>
      {BUTTON_VARIANTS.map((variant) => (
        <Spec key={variant} variant={variant}>
          <Button variant={variant} onClick={act}>
            {variant === "danger" ? t("delete") : t("save")}
          </Button>
        </Spec>
      ))}
      <Spec state="rest">
        <p role="status" className="text-body">
          {t("pressed", { count })}
        </p>
      </Spec>
      <Spec state="disabled">
        <Button disabled onClick={act}>
          {t("cancel")}
        </Button>
      </Spec>
      <Spec state="loading">
        <Button loading onClick={act}>
          {t("save")}
        </Button>
      </Spec>
      <Spec state="icon">
        <Button variant="secondary" icon aria-label={t("close")} onClick={act}>
          <X aria-hidden className="size-4" />
        </Button>
      </Spec>
    </>
  );
}

function TextFieldDemo() {
  const t = useTranslations("uiCatalog.sample");
  const base = { label: t("name"), placeholder: t("namePlaceholder") };
  return (
    <>
      <Spec variant="input" state="rest">
        <TextField {...base} hint={t("hint")} />
      </Spec>
      <Spec variant="textarea">
        <TextArea label={t("notes")} rows={2} />
      </Spec>
      <Spec state="disabled">
        <TextField {...base} disabled defaultValue={t("nameValue")} />
      </Spec>
      <Spec state="error">
        <TextField {...base} error={t("fieldError")} />
      </Spec>
      <Spec state="loading">
        <TextField {...base} loadingText={t("loadingOptions")} />
      </Spec>
    </>
  );
}

function DateInputDemo() {
  const t = useTranslations("uiCatalog.sample");
  const id = useId();
  const locale = useLocale();
  const base = {
    locale,
    // A sample: on a screen, the day the week starts is that of the workspace.
    weekStart: 1,
    labels: {
      previousMonth: t("previousMonth"),
      nextMonth: t("nextMonth"),
      clear: t("clearDate"),
    },
  };
  const field = (
    state: "rest" | "selected" | "disabled",
    props: { defaultValue?: string; disabled?: boolean },
  ) => (
    <Spec state={state}>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-${state}`} className="text-body font-emphasis">
          {t("date")}
        </label>
        <DateInput {...base} {...props} id={`${id}-${state}`} />
      </div>
    </Spec>
  );
  return (
    <>
      {field("rest", {})}
      {field("selected", { defaultValue: "2026-12-14" })}
      {field("disabled", { defaultValue: "2026-12-14", disabled: true })}
    </>
  );
}

function SelectDemo() {
  const t = useTranslations("uiCatalog.sample");
  const options = (["north", "center", "south"] as const).map((id) => (
    <option key={id} value={id}>
      {t(id)}
    </option>
  ));
  return (
    <>
      <Spec state="rest">
        <Select label={t("region")}>{options}</Select>
      </Spec>
      <Spec state="disabled">
        <Select label={t("region")} disabled>
          {options}
        </Select>
      </Spec>
      <Spec state="error">
        <Select label={t("region")} error={t("fieldError")}>
          {options}
        </Select>
      </Spec>
      <Spec state="loading">
        <Select label={t("region")} loadingText={t("loadingOptions")}>
          {options}
        </Select>
      </Spec>
    </>
  );
}

function CheckboxDemo() {
  const t = useTranslations("uiCatalog.sample");
  return (
    <>
      <Spec state="rest">
        <Checkbox label={t("include")} />
      </Spec>
      <Spec state="checked">
        <Checkbox label={t("include")} defaultChecked />
      </Spec>
      <Spec state="indeterminate">
        <Checkbox label={t("include")} indeterminate />
      </Spec>
      <Spec state="disabled">
        <Checkbox label={t("include")} disabled defaultChecked />
      </Spec>
      <Spec state="error">
        <Checkbox label={t("accept")} error={t("checkError")} />
      </Spec>
    </>
  );
}

function SwitchDemo() {
  const t = useTranslations("uiCatalog.sample");
  return (
    <>
      <Spec state="rest">
        <Switch label={t("notify")} />
      </Spec>
      <Spec state="checked">
        <Switch label={t("notify")} defaultChecked />
      </Spec>
      <Spec state="disabled">
        <Switch label={t("notify")} disabled />
      </Spec>
      <Spec state="loading">
        <Switch label={t("notify")} loading />
      </Spec>
    </>
  );
}

function DialogDemo() {
  const t = useTranslations("uiCatalog.sample");
  const footer = (confirm: string, variant: "primary" | "danger") => (
    <>
      <DialogClose asChild>
        <Button variant="secondary">{t("cancel")}</Button>
      </DialogClose>
      <DialogClose asChild>
        <Button variant={variant}>{confirm}</Button>
      </DialogClose>
    </>
  );
  return (
    <>
      <Spec variant="default" state="rest">
        <Dialog
          trigger={<Button variant="secondary">{t("openDialog")}</Button>}
          title={t("dialogTitle")}
          description={t("dialogBody")}
          closeLabel={t("close")}
          footer={footer(t("save"), "primary")}
        >
          <TextField label={t("name")} defaultValue={t("nameValue")} />
        </Dialog>
      </Spec>
      <Spec variant="danger">
        <Dialog
          variant="danger"
          trigger={<Button variant="danger">{t("openDangerDialog")}</Button>}
          title={t("dangerTitle")}
          description={t("dangerBody")}
          closeLabel={t("close")}
          footer={footer(t("delete"), "danger")}
        />
      </Spec>
      <Spec state="disabled">
        <Button variant="secondary" disabled>
          {t("openDisabled")}
        </Button>
      </Spec>
    </>
  );
}

function SheetDemo() {
  const t = useTranslations("uiCatalog.sample");
  return SHEET_SIDES.map((side) => (
    <Spec key={side} variant={side} state={side === "right" ? "rest" : undefined}>
      <Sheet
        side={side}
        trigger={
          <Button variant="secondary">
            {side === "right" ? t("openSheet") : t("openBottomSheet")}
          </Button>
        }
        title={t("sheetTitle")}
        description={t("sheetBody")}
        closeLabel={t("close")}
      >
        <Checkbox label={t("include")} />
        <Select label={t("region")}>
          <option>{t("north")}</option>
          <option>{t("south")}</option>
        </Select>
      </Sheet>
    </Spec>
  ));
}

function MenuDemo() {
  const t = useTranslations("uiCatalog.sample");
  const [last, setLast] = useState<string>(t("none"));
  const item = (id: "duplicate" | "move" | "delete") => ({
    id,
    label: t(id),
    onSelect: () => setLast(t(id)),
  });
  return (
    <>
      <Spec state="rest">
        <Menu
          trigger={<Button variant="secondary">{t("openMenu")}</Button>}
          items={[
            { kind: "label", id: "group", label: t("menuGroup") },
            item("duplicate"),
            { ...item("move"), disabled: true },
            { kind: "separator", id: "line" },
            { ...item("delete"), danger: true },
          ]}
        />
        <p role="status" className="text-body">
          {t("lastAction", { action: last })}
        </p>
      </Spec>
      <Spec state="disabled">
        <Menu
          trigger={
            <Button variant="secondary" disabled>
              {t("openMenu")}
            </Button>
          }
          items={[item("duplicate")]}
        />
      </Spec>
    </>
  );
}

function IconDemo() {
  return (
    <Spec state="rest">
      <span className="flex flex-wrap items-center gap-2 text-foreground">
        {(["check", "success", "alert", "danger", "clock", "info", "lock"] as const).map((name) => (
          <Icon key={name} name={name} />
        ))}
      </span>
    </Spec>
  );
}

function GlyphDemo() {
  return (
    <Spec state="rest">
      <span className="flex flex-wrap items-center gap-2 text-foreground">
        {(["store", "waves", "mountain", "hammer", "lamp", "money", "target"] as const).map(
          (name) => (
            <Glyph key={name} name={name} />
          ),
        )}
      </span>
    </Spec>
  );
}

function SearchFieldDemo() {
  const t = useTranslations("uiCatalog.sample");
  const [query, setQuery] = useState("");
  return (
    <>
      <Spec state="rest">
        <SearchField
          label={t("search")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </Spec>
      <Spec state="disabled">
        <SearchField label={t("search")} disabled />
      </Spec>
    </>
  );
}

function ChoiceMenuDemo() {
  const t = useTranslations("uiCatalog.sample");
  const [value, setValue] = useState("duplicate");
  return (
    <Spec state="rest">
      <ChoiceMenu
        label={t("menuGroup")}
        value={value}
        onChange={setValue}
        options={(["duplicate", "move", "delete"] as const).map((id) => ({
          value: id,
          label: t(id),
        }))}
      />
    </Spec>
  );
}

function PopoverDemo() {
  const t = useTranslations("uiCatalog.sample");
  return (
    <Spec state="rest">
      <Popover label={t("search")} trigger={<Button variant="secondary">{t("search")}</Button>}>
        <TextField label={t("search")} />
      </Popover>
    </Spec>
  );
}

function TabsDemo() {
  const t = useTranslations("uiCatalog.sample");
  return (
    <Spec state="rest" wide>
      <div data-state="disabled" className="w-full">
        <Tabs
          label={t("tabsLabel")}
          items={[
            { id: "summary", label: t("summary"), content: t("summaryBody") },
            { id: "detail", label: t("detail"), content: t("detailBody"), disabled: true },
            { id: "history", label: t("history"), content: t("historyBody") },
          ]}
        />
      </div>
    </Spec>
  );
}

function TooltipDemo() {
  const t = useTranslations("uiCatalog.sample");
  return (
    <Spec state="rest">
      <Tooltip content={t("tooltipBody")}>
        <Button variant="secondary">{t("tooltipTrigger")}</Button>
      </Tooltip>
    </Spec>
  );
}

function NoticeDemo() {
  const t = useTranslations("uiCatalog");
  const [open, setOpen] = useState(true);
  return (
    <>
      {NOTICE_TONES.map((tone) => (
        <Spec key={tone} variant={tone} state={tone === "info" ? "rest" : undefined} wide>
          <Notice tone={tone} toneLabel={t(`tones.${tone}`)} title={t("sample.noticeTitle")}>
            {t("sample.noticeBody")}
          </Notice>
        </Spec>
      ))}
      <Spec state="dismissible" wide>
        {open ? (
          <Notice
            toneLabel={t("tones.info")}
            title={t("sample.noticeTitle")}
            action={<Button variant="secondary">{t("sample.review")}</Button>}
            dismissLabel={t("sample.dismiss")}
            onDismiss={() => setOpen(false)}
          />
        ) : (
          <Button variant="secondary" onClick={() => setOpen(true)}>
            {t("sample.restore")}
          </Button>
        )}
      </Spec>
    </>
  );
}

function BadgeDemo() {
  const t = useTranslations("uiCatalog.sample");
  return BADGE_TONES.map((tone) => (
    <Spec key={tone} variant={tone} state={tone === "neutral" ? "rest" : undefined}>
      <Badge tone={tone}>{t("badge")}</Badge>
    </Spec>
  ));
}

const DELTAS: Record<DeltaDirection, number | null> = {
  up: 0.125,
  down: -0.04,
  flat: 0,
  missing: null,
};

function DeltaBadgeDemo() {
  const t = useTranslations("uiCatalog.delta");
  const format = useAppFormat();
  const labels = { up: t("up"), down: t("down"), flat: t("flat"), missing: t("missing") };
  const tones = { good: t("good"), bad: t("bad") };
  return DELTA_GOOD_WHEN.map((goodWhen) => (
    <Spec key={goodWhen} variant={goodWhen} wide>
      <div className="flex flex-wrap gap-3">
        {DELTA_DIRECTIONS.map((direction) => {
          const change = DELTAS[direction];
          return (
            <span key={direction} data-state={direction}>
              <DeltaBadge
                change={change}
                decimals={null}
                text={change === null ? "" : format.change(change)}
                goodWhen={goodWhen}
                labels={labels}
                tones={tones}
              />
            </span>
          );
        })}
      </div>
    </Spec>
  ));
}

function CardDemo() {
  const t = useTranslations("uiCatalog.sample");
  return CARD_VARIANTS.map((variant) => (
    <Spec key={variant} variant={variant} state={variant === "flat" ? "rest" : undefined}>
      <Card variant={variant} title={t("cardTitle")} actions={<Badge>{t("badge")}</Badge>}>
        <p className="text-body text-muted-foreground">{t("cardBody")}</p>
      </Card>
    </Spec>
  ));
}

const ROWS = [
  { id: "north", orders: 1240, amount: 98500.5 },
  { id: "center", orders: 3015, amount: 210430.25 },
  { id: "south", orders: 87, amount: 6120 },
] as const;

function TableDemo() {
  const t = useTranslations("uiCatalog.sample");
  const format = useAppFormat();
  const [sort, setSort] = useState<SortDirection>("none");
  const rows =
    sort === "none"
      ? ROWS
      : [...ROWS].sort((a, b) => (sort === "ascending" ? 1 : -1) * (a.orders - b.orders));
  const amount = (n: number) => format.number(n, 2);
  return (
    <Spec state="rest" wide>
      <div data-state="sorted" className="w-full">
        <Table label={t("tableLabel")}>
          <TableHead>
            <TableRow>
              <TableHeader>{t("region")}</TableHeader>
              <TableHeader
                numeric
                sort={sort}
                onSort={() => setSort(sort === "ascending" ? "descending" : "ascending")}
              >
                {t("orders")}
              </TableHeader>
              <TableHeader numeric>{t("amount")}</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((row) => (
              <TableRow
                key={row.id}
                selected={row.id === "center"}
                {...(row.id === "center" ? { "data-state": "selected" } : {})}
              >
                <TableCell>{t(row.id)}</TableCell>
                <TableCell numeric>{format.number(row.orders)}</TableCell>
                <TableCell numeric>{amount(row.amount)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </Spec>
  );
}

function PaginationDemo() {
  const t = useTranslations("uiCatalog.sample");
  const [page, setPage] = useState(1);
  const labels = (current: number, count: number) => ({
    navigation: t("pagination"),
    previous: t("previous"),
    next: t("next"),
    position: t("position", { page: current, count }),
  });
  return (
    <>
      <Spec state="rest" wide>
        <Pagination page={page} pageCount={3} onPageChange={setPage} labels={labels(page, 3)} />
      </Spec>
      <Spec state="disabled" wide>
        <Pagination page={1} pageCount={1} onPageChange={setPage} labels={labels(1, 1)} />
      </Spec>
    </>
  );
}

function SkeletonDemo() {
  return SKELETON_SHAPES.map((shape) => (
    <Spec key={shape} variant={shape} state={shape === "line" ? "loading" : undefined}>
      <Skeleton shape={shape} />
    </Spec>
  ));
}

function DataStateDemo() {
  const [retries, setRetries] = useState(0);
  const t = useTranslations("uiCatalog.sample");
  return (
    <>
      {DATA_STATES.map((kind) => (
        <Spec key={kind} state={kind} wide>
          <div className="w-full rounded-theme border bg-card">
            <AppDataState kind={kind} onRetry={() => setRetries((n) => n + 1)} />
          </div>
          {kind === "error" ? (
            <p className="text-caption">{t("pressed", { count: retries })}</p>
          ) : null}
        </Spec>
      ))}
    </>
  );
}

const DEMOS: Record<UiComponentId, ComponentType> = {
  button: ButtonDemo,
  textField: TextFieldDemo,
  icon: IconDemo,
  glyph: GlyphDemo,
  searchField: SearchFieldDemo,
  select: SelectDemo,
  dateInput: DateInputDemo,
  checkbox: CheckboxDemo,
  switch: SwitchDemo,
  dialog: DialogDemo,
  sheet: SheetDemo,
  menu: MenuDemo,
  choiceMenu: ChoiceMenuDemo,
  popover: PopoverDemo,
  tabs: TabsDemo,
  tooltip: TooltipDemo,
  notice: NoticeDemo,
  badge: BadgeDemo,
  deltaBadge: DeltaBadgeDemo,
  card: CardDemo,
  table: TableDemo,
  pagination: PaginationDemo,
  skeleton: SkeletonDemo,
  dataState: DataStateDemo,
};

export function UiCatalog() {
  const t = useTranslations("uiCatalog");
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <nav aria-label={t("index")}>
        <ul className="flex flex-wrap gap-2">
          {UI_COMPONENT_IDS.map((id) => (
            <li key={id}>
              <a
                href={`#ui-${id}`}
                className="inline-flex min-h-control items-center text-body text-primary underline"
              >
                {t(`names.${id}`)}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      {UI_COMPONENT_IDS.map((id) => {
        const Demo = DEMOS[id];
        return (
          <section
            key={id}
            id={`ui-${id}`}
            data-ui={id}
            aria-label={t(`names.${id}`)}
            className="flex min-w-0 flex-col gap-4 rounded-theme border bg-background p-card"
          >
            <h3 className="text-body-large font-strong">{t(`names.${id}`)}</h3>
            <div className="grid min-w-0 gap-4 sm:grid-cols-2">
              <Demo />
            </div>
          </section>
        );
      })}
    </div>
  );
}
