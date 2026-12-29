"use client";

import { useRouter } from "next/navigation";
import { useMessages, useTranslations } from "next-intl";
import { type ChangeEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { describedBy, Field, inputClass } from "@/components/forms/field";
import { buttonPrimary, buttonSecondary } from "@/components/state-panel";
import { callApi } from "@/lib/api-client";
import {
  type ApiProblem,
  type ConnectionTestReport,
  errorsByField,
  type FormDefinition,
  type FormField,
  type FormValue,
  type FormValues,
  groupFields,
  initialValues,
  isTestReport,
  leavesUnencrypted,
  minutesToWait,
  secretsToRewrite,
  toConfig,
} from "@/lib/connector-form";
import { SecretArea } from "./secret-area";
import { TestResult, useSourceErrorText } from "./test-result";

/** What is saved of a connection being edited. */
export interface SavedConnection {
  id: string;
  name: string;
  config: Readonly<Record<string, FormValue>>;
  /** The fields with a saved secret. Never its value. */
  storedSecrets: string[];
  /** Why what was saved could not be read, if it could not. */
  problem: string | null;
}

type Banner = { kind: "problem"; problem: ApiProblem } | { kind: "saved" } | null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** What was saved as the API returns it on changing a connection, if it has that shape. */
function savedFrom(body: unknown): Pick<SavedConnection, "config" | "storedSecrets"> | null {
  const connection = isRecord(body) && isRecord(body.connection) ? body.connection : null;
  if (!connection || !isRecord(connection.config) || !Array.isArray(connection.storedSecrets)) {
    return null;
  }
  const config: Record<string, FormValue> = {};
  for (const [key, value] of Object.entries(connection.config)) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      config[key] = value;
    }
  }
  return {
    config,
    storedSecrets: connection.storedSecrets.filter((key) => typeof key === "string"),
  };
}

/**
 * The form of a connection, without one line about a connector: its fields, which are secrets and
 * when each one appears come from the declaration (`definition`). It creates, or edits if it brings
 * what is saved. It includes the step-by-step test with the data that is typed.
 */
export function ConnectionForm({
  slug,
  definition,
  nameMaxLength,
  saved,
}: {
  slug: string;
  definition: FormDefinition;
  /** The maximum length of the name, the same the server demands. */
  nameMaxLength: number;
  saved?: SavedConnection;
}) {
  const t = useTranslations("connections");
  const problemTexts = useMessages().connections.problems;
  const router = useRouter();
  const sourceError = useSourceErrorText();
  const { fields } = definition;
  const base = `/api/w/${encodeURIComponent(slug)}/connections`;

  // What is saved against which what is typed is compared. It changes each time it is saved: if it
  // stayed at what there was on opening the screen, after changing a readable piece of data the
  // form would keep asking for the secrets on each following save.
  const [baseline, setBaseline] = useState(() => ({
    values: initialValues(fields, saved?.config),
    stored: saved?.storedSecrets ?? [],
  }));
  const original = baseline.values;
  const [name, setName] = useState(saved?.name ?? "");
  const [values, setValues] = useState<FormValues>(original);
  const [cleared, setCleared] = useState<ReadonlySet<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [banner, setBanner] = useState<Banner>(null);
  const [report, setReport] = useState<ConnectionTestReport | null>(null);
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  // What a newer version saved only lets the name be changed (ADR 0022).
  const nameOnly = saved?.problem === "newer_version";
  // What was saved could not be read whole: the server asks again for each saved secret.
  const stale = saved?.problem && saved.problem !== "newer_version" ? saved.problem : null;
  const stored = baseline.stored;
  const rewrite = new Set(secretsToRewrite(fields, stored, original, values, stale !== null));
  const { main, advanced } = groupFields(fields, values);

  const set = (key: string, value: string | boolean) => {
    setValues((current) => ({ ...current, [key]: value }));
    setErrors((current) => {
      if (!Object.hasOwn(current, key)) return current;
      const { [key]: _gone, ...rest } = current;
      return rest;
    });
  };

  const toggleClear = (key: string, on: boolean) => {
    setCleared((current) => {
      const next = new Set(current);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
    if (on) set(key, "");
  };

  /**
   * What is missing before sending, so as not to spend a round trip to the server on the obvious.
   */
  const missing = (): Record<string, string> => {
    const found: Record<string, string> = {};
    if (name.trim() === "") found.name = "required";
    if (nameOnly) return found;
    for (const field of [...main, ...advanced]) {
      const empty = values[field.key] === "";
      if (field.kind === "secret") {
        // A saved secret is kept, unless it has to be typed again. An optional one that was already
        // there is typed again or removed.
        const needed = stored.includes(field.key) ? rewrite.has(field.key) : field.required;
        if (empty && needed && !cleared.has(field.key)) found[field.key] = "required";
      } else if (field.required && field.kind !== "boolean" && empty) {
        found[field.key] = "required";
      }
    }
    return found;
  };

  const showProblem = (problem: ApiProblem) => {
    if (problem.kind === "secrets_required") {
      setErrors(Object.fromEntries(problem.fields.map((key) => [key, "required"])));
    } else if (problem.kind === "fields") {
      setErrors(errorsByField(problem.problems));
    }
    setBanner({ kind: "problem", problem });
  };

  const run = async (kind: "save" | "test") => {
    setBanner(null);
    const early = missing();
    // Testing does not need the name.
    if (kind === "test") delete early.name;
    if (Object.keys(early).length > 0) {
      setErrors(early);
      return;
    }
    setErrors({});
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setBusy(kind);
    try {
      const config = toConfig(fields, values);
      if (kind === "test") {
        setReport(null);
        const result = await callApi(`${base}/test`, {
          method: "POST",
          body: {
            connectorId: definition.connectorId,
            config,
            // The same that would be saved is tested: without the secrets asked to be removed.
            ...(saved
              ? {
                  connectionId: saved.id,
                  ...(cleared.size > 0 ? { clearSecrets: [...cleared] } : {}),
                }
              : {}),
          },
          signal: controller.signal,
        });
        if (result.ok) {
          const body = result.body as { report?: unknown } | null;
          if (body && isTestReport(body.report)) setReport(body.report);
          else setBanner({ kind: "problem", problem: { kind: "other" } });
        } else if (!result.aborted) {
          showProblem(result.problem);
        }
        return;
      }
      const result = saved
        ? await callApi(`${base}/${encodeURIComponent(saved.id)}`, {
            method: "PATCH",
            body: nameOnly
              ? { name }
              : {
                  name,
                  config,
                  ...(cleared.size > 0 ? { clearSecrets: [...cleared] } : {}),
                },
            signal: controller.signal,
          })
        : await callApi(base, {
            method: "POST",
            body: { name, connectorId: definition.connectorId, config },
            signal: controller.signal,
          });
      if (result.ok) {
        if (saved) {
          setBanner({ kind: "saved" });
          setCleared(new Set());
          // What was saved is from now on the starting point, and the secrets that were typed are
          // no longer kept on the screen.
          const fresh = nameOnly ? null : savedFrom(result.body);
          if (fresh) {
            const next = initialValues(fields, fresh.config);
            setBaseline({ values: next, stored: fresh.storedSecrets });
            setValues(next);
          } else {
            setValues((current) => {
              const next = { ...current };
              for (const field of fields) if (field.kind === "secret") next[field.key] = "";
              return next;
            });
          }
          router.refresh();
        } else {
          const body = result.body as { connection?: { id?: unknown } } | null;
          const id = body?.connection?.id;
          router.push(
            typeof id === "string"
              ? `/w/${encodeURIComponent(slug)}/connections/${encodeURIComponent(id)}`
              : `/w/${encodeURIComponent(slug)}/connections`,
          );
          router.refresh();
        }
      } else if (!result.aborted) {
        showProblem(result.problem);
      }
    } finally {
      if (abort.current === controller) setBusy(null);
    }
  };

  const renderField = (field: FormField) => {
    const id = `field-${field.key}`;
    const error = errors[field.key];
    const isStored = field.kind === "secret" && stored.includes(field.key);
    const mustRewrite = isStored && rewrite.has(field.key);
    const dropped = cleared.has(field.key);
    const hint = mustRewrite
      ? t("form.secretRewrite")
      : isStored
        ? t("form.secretStored")
        : field.help;
    const unencrypted = leavesUnencrypted(field, values);
    const described = describedBy(id, error, hint);
    const common = {
      id,
      // A secret carries no name: if the browser submitted the form on its own, before the page
      // code loads, it would put it in the address.
      ...(field.kind === "secret" ? {} : { name: field.key }),
      disabled: busy !== null || nameOnly || dropped,
      ...described,
      ...(unencrypted
        ? { "aria-describedby": [described["aria-describedby"], `${id}-warning`].join(" ").trim() }
        : {}),
    };
    let control: ReactNode;
    switch (field.kind) {
      case "boolean":
        control = (
          <input
            {...common}
            type="checkbox"
            checked={values[field.key] === true}
            onChange={(e) => set(field.key, e.target.checked)}
            className="size-5 self-start"
          />
        );
        break;
      case "select":
        control = (
          <select
            {...common}
            value={String(values[field.key] ?? "")}
            onChange={(e) => set(field.key, e.target.value)}
            className={inputClass}
          >
            {/* Only an optional field that brings no default value can be left unchosen. */}
            {values[field.key] === "" || (!field.required && field.default === undefined) ? (
              <option value="">{t("form.choose")}</option>
            ) : null}
            {field.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        );
        break;
      default: {
        const text = String(values[field.key] ?? "");
        const secret = field.kind === "secret";
        if (secret && field.multiline) {
          // A text box is not masked like a password: the secret stays hidden.
          control = (
            <SecretArea
              id={id}
              label={field.label}
              value={text}
              onChange={(value) => set(field.key, value)}
              disabled={common.disabled}
              maxLength={field.maxLength}
              describedBy={common["aria-describedby"]}
              invalid={error !== undefined}
            />
          );
          break;
        }
        const shared = {
          ...common,
          value: text,
          onChange: (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
            set(field.key, e.target.value),
          autoComplete: secret ? "new-password" : "off",
          spellCheck: false,
          ...(field.maxLength === undefined ? {} : { maxLength: field.maxLength }),
          ...(field.example === undefined ? {} : { placeholder: field.example }),
        };
        control = field.multiline ? (
          <textarea {...shared} rows={4} className={`${inputClass} h-auto py-2 font-mono`} />
        ) : (
          <input
            {...shared}
            type={secret ? "password" : "text"}
            inputMode={field.kind === "integer" ? "numeric" : undefined}
            className={inputClass}
          />
        );
      }
    }
    return (
      <div key={field.key} className="flex flex-col gap-2">
        <Field id={id} label={field.label} hint={hint} error={error}>
          {control}
        </Field>
        {/* The region always exists: that way a screen reader announces the notice when it appears. */}
        {field.options.some((option) => option.unencrypted) ? (
          <p id={`${id}-warning`} role="status" className="text-body text-warning empty:hidden">
            {unencrypted ? t("form.unencrypted") : null}
          </p>
        ) : null}
        {isStored && !field.required ? (
          <label className="flex items-center gap-2 text-body">
            <input
              type="checkbox"
              checked={dropped}
              disabled={busy !== null || nameOnly}
              onChange={(e) => toggleClear(field.key, e.target.checked)}
              className="size-4"
            />
            {t("form.secretClear")}
          </label>
        ) : null}
      </div>
    );
  };

  function describeProblem(p: ApiProblem): string | null {
    switch (p.kind) {
      case "secrets_required":
        return t("form.secretsRequired");
      case "newer_version":
        return t("form.newerVersion");
      case "source":
        return sourceError(p.errorClass);
      case "name_taken":
        return t("form.nameTaken");
      case "rate_limited":
        return t("errors.testLimited", {
          minutes: minutesToWait(p.retryAfterSeconds),
        });
      case "change_limited":
        return t("errors.changeLimited", {
          minutes: minutesToWait(p.retryAfterSeconds),
        });
      case "forbidden":
        return t("errors.forbidden");
      case "not_found":
        return t("errors.notFound");
      case "unauthenticated":
        return t("errors.unauthenticated");
      case "fields":
        return null;
      default:
        return t("errors.unexpected");
    }
  }

  const problem = banner?.kind === "problem" ? banner.problem : null;
  const problemText = problem ? describeProblem(problem) : null;

  return (
    <div className="flex flex-col gap-6">
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void run("save");
        }}
        className="flex flex-col gap-5"
      >
        {nameOnly ? (
          <p role="status" className="text-body text-warning">
            {t("form.newerVersion")}
          </p>
        ) : null}
        {stale ? (
          <p role="status" className="text-body text-warning">
            {Object.hasOwn(problemTexts, stale)
              ? `${t(`problems.${stale as keyof typeof problemTexts}`)} `
              : null}
            {t("form.unreadable")}
          </p>
        ) : null}
        <Field
          id="field-connection-name"
          label={t("form.name")}
          hint={t("form.nameHint")}
          error={errors.name ?? (problem?.kind === "name_taken" ? "nameTaken" : undefined)}
        >
          <input
            id="field-connection-name"
            name="name"
            value={name}
            disabled={busy !== null}
            onChange={(e) => {
              setName(e.target.value);
              setErrors(({ name: _gone, ...rest }) => rest);
            }}
            autoComplete="off"
            maxLength={nameMaxLength}
            className={inputClass}
            {...describedBy("field-connection-name", errors.name, t("form.nameHint"))}
          />
        </Field>
        {nameOnly ? null : main.map(renderField)}
        {!nameOnly && advanced.length > 0 ? (
          <details className="rounded-theme border p-3">
            <summary className="cursor-pointer text-body font-emphasis">
              {t("form.advanced")}
            </summary>
            <div className="mt-3 flex flex-col gap-5">{advanced.map(renderField)}</div>
          </details>
        ) : null}

        {problemText ? <FormErrorText text={problemText} /> : null}
        {banner?.kind === "saved" ? (
          <p role="status" className="text-body text-success">
            {t("form.saved")}
          </p>
        ) : null}

        <div className="flex flex-wrap gap-3">
          <button type="submit" disabled={busy !== null} className={buttonPrimary}>
            {saved
              ? busy === "save"
                ? t("form.saving")
                : t("form.save")
              : busy === "save"
                ? t("form.creating")
                : t("form.create")}
          </button>
          {nameOnly ? null : (
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void run("test")}
              className={buttonSecondary}
            >
              {busy === "test" ? t("form.testing") : t("form.test")}
            </button>
          )}
        </div>
      </form>
      {report ? <TestResult report={report} /> : null}
    </div>
  );
}

/** An error of the whole form whose text already comes in the screen language. */
function FormErrorText({ text }: { text: string }) {
  return (
    <p role="alert" className="rounded-theme border border-danger px-3 py-2 text-body text-danger">
      {text}
    </p>
  );
}
