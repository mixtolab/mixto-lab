"use client";

/** Two tables and the column of each that says the same: whether they match is seen under the map. */
import type { DataModel, DataModelRelation } from "@mixto/core/data-model";
import { Select } from "@mixto/ui";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";
import { buttonPrimary, buttonSecondary } from "@/components/forms/classes";
import type { MapTable, ModelMap } from "@/lib/model-map/graph";
import { joinedTables, joinOf, sameKind } from "@/lib/model-map/joinable";

export function JoinPanel({
  model,
  map,
  table,
  onTry,
  onJoin,
  onClose,
}: {
  model: DataModel;
  map: ModelMap;
  /** The one that was being looked at. */
  table: string;
  /** What is being tried; it must not change from one draw to the next. */
  onTry: (relation: DataModelRelation | null) => void;
  onJoin: (relation: DataModelRelation) => void;
  onClose: () => void;
}) {
  const t = useTranslations("models.map");
  const tables = [...map.facts, ...map.lookups];
  const joined = joinedTables(model, table);
  const others = tables.filter((one) => one.name !== table && !joined.has(one.name));
  const [other, setOther] = useState(others[0]?.name ?? "");
  const [mine, setMine] = useState("");
  const [theirs, setTheirs] = useState("");
  const own = tables.find((one) => one.name === table);
  const their = others.find((one) => one.name === other);
  const columnsOf = (one: MapTable | undefined) =>
    [...(one?.used ?? []), ...(one?.unused ?? [])].filter(
      ({ hidden, missing }) => !hidden && !missing,
    );
  const chosen = columnsOf(own).find((one) => one.name === mine);
  // What cannot be equal to it is not offered.
  const fitting = columnsOf(their).filter((one) => chosen === undefined || sameKind(one, chosen));
  const by = fitting.some((one) => one.name === theirs) ? theirs : "";
  const relation = useMemo(
    () =>
      mine === "" || by === "" || other === ""
        ? null
        : joinOf(map, { table, column: mine }, { table: other, column: by }),
    [map, table, mine, other, by],
  );
  useEffect(() => onTry(relation), [relation, onTry]);
  useEffect(() => () => onTry(null), [onTry]);
  const columns = (
    label: string,
    value: string,
    from: ReturnType<typeof columnsOf>,
    onChange: (name: string) => void,
  ) => (
    <Select label={label} value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">{t("chooseColumn")}</option>
      {from.map((one) => (
        <option key={one.name} value={one.name}>
          {one.label}
        </option>
      ))}
    </Select>
  );
  return (
    <form
      className="flex min-h-full flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (relation !== null) onJoin(relation);
      }}
    >
      <div className="flex flex-1 flex-col gap-3 p-4">
        {columns(t("columnOf", { table: own?.title ?? table }), mine, columnsOf(own), setMine)}
        <Select
          label={t("withTable")}
          value={other}
          onChange={(event) => {
            setOther(event.target.value);
            setTheirs("");
          }}
        >
          {others.map((one) => (
            <option key={one.name} value={one.name}>
              {one.title}
            </option>
          ))}
        </Select>
        {columns(t("columnOf", { table: their?.title ?? other }), by, fitting, setTheirs)}
      </div>
      <div className="sticky bottom-0 flex flex-wrap gap-2 border-t bg-background px-4 py-3">
        <button type="submit" disabled={relation === null} className={`flex-1 ${buttonPrimary}`}>
          {t("joinNow")}
        </button>
        <button type="button" className={buttonSecondary} onClick={onClose}>
          {t("cancel")}
        </button>
      </div>
    </form>
  );
}
