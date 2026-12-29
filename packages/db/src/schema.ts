/**
 * Esquema de la base de configuración (F0). Convenciones:
 * - Identificadores UUID v7 generados por la app.
 * - Fechas con zona horaria.
 * - Toda tabla que no sea de identidad lleva workspace_id con borrado en cascada.
 * - Las tablas de fases siguientes llegan como migraciones nuevas, sin modificar estas.
 */
import {
  ACCESS_COLUMN_NAME_MAX_LENGTH,
  AGENT_CALL_OUTCOMES,
  AGENT_CALL_RETENTION_DAYS_MAX,
  AGENT_CALLS_PER_DAY_MAX,
  AGENT_EXTREMES,
  AGENT_LIMIT_REASONS,
  AGENT_OUTPUT_LEVELS,
  AGENT_SUMMARY_INITIAL,
  ANALYST_QUESTIONS_PER_DAY_MAX,
  ANALYST_TURN_OUTCOMES,
  DATASET_DESCRIPTION_MAX_LENGTH,
  DATASET_NAME_MAX_LENGTH,
  DATASET_NOTE_MAX_LENGTH,
  DATASET_QUERY_MAX_LENGTH,
  FILE_UPLOAD_MAX_PARTS,
  FILE_UPLOAD_NAME_MAX_LENGTH,
  MATERIALIZATION_FINGERPRINT_MAX_LENGTH,
  MATERIALIZATION_NAME_MAX_BYTES,
  PAGE_FOLDER_MAX_LENGTH,
  PAGE_NAME_PATTERN,
  PAGE_NOTE_MAX_LENGTH,
  PAGE_SLUG_MAX_LENGTH,
  PAGE_TITLE_NAME_MAX_LENGTH,
  PROTECTED_COLUMN_CLASSES,
  ROW_POLICY_OPERATORS,
  SAVED_DATASET_FALLBACKS,
  USER_ATTRIBUTE_TYPES,
  USER_ATTRIBUTE_VALUE_MAX_LENGTH,
  uuidv7,
} from "@mixto/core";
import {
  DATA_MODEL_DESCRIPTION_MAX_LENGTH,
  DATA_MODEL_NAME_MAX_LENGTH,
  DATA_MODEL_NOTE_MAX_LENGTH,
} from "@mixto/core/data-model";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  type PgTableExtraConfigValue,
  pgSchema,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const id = () =>
  uuid("id")
    .primaryKey()
    .$defaultFn(() => uuidv7());
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
const workspaceId = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspace.id, { onDelete: "cascade" });

// ── Identidad (la administra la librería de autenticación) ─────────────────────────────

export const user = pgTable(
  "user",
  {
    id: id(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text("image"),
    locale: text("locale"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  // El correo se guarda en minúsculas: así no hay dos cuentas que solo difieren en mayúsculas.
  (t) => [check("user_email_lowercase_check", sql`${t.email} = lower(${t.email})`)],
);

export const session = pgTable(
  "session",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    token: text("token").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    /**
     * Cuándo esta sesión probó por última vez quién es la persona, con la hora de la base: escribió
     * su contraseña en la cuenta o volvió a identificarse en el proveedor (ADR 0117, SA-15). Nula si
     * nunca lo hizo; entrar no cuenta. Ver y cerrar sesiones pide que sea de hace poco. La librería
     * de autenticación no la conoce ni la escribe.
     */
    identifiedAt: timestamp("identified_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("session_user_id_idx").on(t.userId)],
);

export const account = pgTable(
  "account",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    providerId: text("provider_id").notNull(),
    accountId: text("account_id").notNull(),
    password: text("password"),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("account_provider_account_idx").on(t.providerId, t.accountId),
    index("account_user_id_idx").on(t.userId),
  ],
);

export const verification = pgTable(
  "verification",
  {
    id: id(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("verification_identifier_idx").on(t.identifier)],
);

/**
 * Intentos fallidos de entrada por clave. La clave es la huella del correo o la dirección de
 * quien intenta, nunca el correo en claro. Tras varios fallos seguidos, `blocked_until` dice
 * hasta cuándo se rechaza el siguiente intento. Las filas viejas se borran solas al usarse.
 */
export const authThrottle = pgTable(
  "auth_throttle",
  {
    key: text("key").primaryKey(),
    failures: integer("failures").notNull().default(0),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }).notNull(),
    blockedUntil: timestamp("blocked_until", { withTimezone: true }),
  },
  (t) => [
    index("auth_throttle_last_attempt_idx").on(t.lastAttemptAt),
    check("auth_throttle_failures_check", sql`${t.failures} >= 0`),
  ],
);

// ── Espacio de trabajo ─────────────────────────────────────────────────────────────────

export const workspace = pgTable(
  "workspace",
  {
    id: id(),
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    timezone: text("timezone").notNull(),
    /** Idioma de la interfaz para quien no eligió uno. */
    locale: text("locale").notNull(),
    /** Cómo se escriben números y fechas (`es-CL`). Vacío: como en `locale`. */
    formatLocale: text("format_locale"),
    currency: text("currency").notNull(),
    /** Primer día de la semana: 1 lunes ... 7 domingo (ISO 8601). */
    weekStart: smallint("week_start").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("workspace_week_start_check", sql`${t.weekStart} between 1 and 7`),
    check("workspace_slug_check", sql`${t.slug} ~ '^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$'`),
    check("workspace_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check(
      "workspace_format_locale_check",
      sql`${t.formatLocale} ~ '^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|[0-9]{3}))?$'`,
    ),
  ],
);

/**
 * Persona en un espacio con su rol. El rol es la clave de una lista de permisos (ver
 * @mixto/core), no un tipo fijo: los roles propios de F4 no obligan a migrar esta tabla.
 */
export const member = pgTable(
  "member",
  {
    id: id(),
    workspaceId: workspaceId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("member_workspace_user_idx").on(t.workspaceId, t.userId),
    index("member_user_id_idx").on(t.userId),
  ],
);

export const group = pgTable(
  "group",
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text("name").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("group_workspace_name_idx").on(t.workspaceId, t.name),
    // Permite que group_member apunte al grupo junto con su espacio.
    unique("group_workspace_id_unique").on(t.workspaceId, t.id),
  ],
);

/**
 * Persona en un grupo. La base exige que el grupo sea del mismo espacio y que la persona sea
 * miembro de ese espacio: al quitar a alguien del espacio, sale también de sus grupos.
 */
export const groupMember = pgTable(
  "group_member",
  {
    workspaceId: workspaceId(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => group.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.groupId, t.userId] }),
    foreignKey({
      name: "group_member_same_workspace_group_fk",
      columns: [t.workspaceId, t.groupId],
      foreignColumns: [group.workspaceId, group.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "group_member_is_member_fk",
      columns: [t.workspaceId, t.userId],
      foreignColumns: [member.workspaceId, member.userId],
    }).onDelete("cascade"),
    index("group_member_workspace_user_idx").on(t.workspaceId, t.userId),
  ],
);

/** Invitación con vencimiento. Se guarda el hash del token, nunca el token. */
export const invitation = pgTable(
  "invitation",
  {
    id: id(),
    workspaceId: workspaceId(),
    email: text("email").notNull(),
    role: text("role").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    invitedBy: uuid("invited_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("invitation_workspace_idx").on(t.workspaceId),
    check("invitation_email_lowercase_check", sql`${t.email} = lower(${t.email})`),
  ],
);

export const PASSWORD_RESET_ORIGINS = ["email", "admin", "operator"] as const;
export type PasswordResetOrigin = (typeof PASSWORD_RESET_ORIGINS)[number];

/**
 * Enlace para elegir una contraseña nueva. Se guarda el hash del token, nunca el token. Cada
 * persona tiene a lo más uno: pedir otro reemplaza al anterior, y usarlo lo borra.
 *
 * `origin` dice por dónde salió: `email` (la persona lo pidió y le llegó por correo), `admin`
 * (lo generó un administrador, que queda en `created_by`, desde el espacio `workspace_id`) u
 * `operator` (lo generó quien opera la instalación con el comando de consola).
 */
export const passwordReset = pgTable(
  "password_reset",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    origin: text("origin", { enum: PASSWORD_RESET_ORIGINS }).notNull(),
    createdBy: uuid("created_by").references(() => user.id, { onDelete: "set null" }),
    workspaceId: uuid("workspace_id").references(() => workspace.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("password_reset_user_idx").on(t.userId),
    index("password_reset_expires_idx").on(t.expiresAt),
    check("password_reset_origin_check", sql`${t.origin} in ('email', 'admin', 'operator')`),
    // Un enlace hecho por un administrador siempre dice desde qué espacio se hizo.
    check(
      "password_reset_admin_workspace_check",
      sql`${t.origin} <> 'admin' or ${t.workspaceId} is not null`,
    ),
  ],
);

/** Lo que una persona le entrega a un agente. Es la misma lista que la del contrato de herramienta. */
export const AGENT_GRANT_SCOPES = ["structure", "data", "drafts"] as const;
export type AgentGrantScope = (typeof AGENT_GRANT_SCOPES)[number];

export const AGENT_GRANT_NAME_MAX_LENGTH = 80;

/**
 * Una autorización: una persona deja que un agente actúe por ella en un espacio, con un ámbito y
 * hasta una fecha (F2b, ADR 0259). Hoy se usa con una llave; se guarda su huella, nunca la llave.
 *
 * Cuelga de la fila de miembro: quitar a la persona del espacio borra sus autorizaciones, y si
 * vuelve a entrar no reviven. Los permisos no se copian aquí: se leen de la persona en cada llamada.
 */
export const agentGrant = pgTable(
  "agent_grant",
  {
    id: id(),
    workspaceId: workspaceId(),
    userId: uuid("user_id").notNull(),
    /** Cómo la llamó la persona, para reconocerla. */
    name: text("name").notNull(),
    scope: text("scope", { enum: AGENT_GRANT_SCOPES }).notNull(),
    secretHash: text("secret_hash").notNull().unique(),
    /** Las últimas letras de la llave, para reconocerla en una lista. */
    secretEnding: text("secret_ending").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** Se anota a lo más una vez por minuto. */
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: uuid("revoked_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: "agent_grant_is_member_fk",
      columns: [t.workspaceId, t.userId],
      foreignColumns: [member.workspaceId, member.userId],
    }).onDelete("cascade"),
    index("agent_grant_member_idx").on(t.workspaceId, t.userId),
    check("agent_grant_scope_check", sql`${t.scope} in ('structure', 'data', 'drafts')`),
    check(
      "agent_grant_name_check",
      sql`char_length(${t.name}) between 1 and ${sql.raw(String(AGENT_GRANT_NAME_MAX_LENGTH))}`,
    ),
    // Solo la huella y cuatro letras: una llave entera no cabe en ninguna de las dos.
    check("agent_grant_secret_hash_check", sql`${t.secretHash} ~ '^[0-9a-f]{64}$'`),
    check("agent_grant_secret_ending_check", sql`char_length(${t.secretEnding}) = 4`),
    check("agent_grant_expires_check", sql`${t.expiresAt} > ${t.createdAt}`),
    check("agent_grant_revoked_check", sql`${t.revokedBy} is null or ${t.revokedAt} is not null`),
  ],
);

/**
 * Lo que un espacio decide sobre los agentes que entran por la puerta (F2b tarea 12, ADR 0281).
 * Sin fila, la puerta está apagada: el interruptor no se enciende solo.
 */
export const agentSettings = pgTable(
  "agent_settings",
  {
    workspaceId: uuid("workspace_id")
      .primaryKey()
      .references(() => workspace.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(false),
    /** Llamadas por autorización en 24 horas. Nulo: el valor de fábrica (`@mixto/core`). */
    callsPerDay: integer("calls_per_day"),
    /** Días que se guarda la actividad. Nulo: el valor de fábrica (`@mixto/core`). */
    retentionDays: integer("retention_days"),
    updatedAt: updatedAt(),
    updatedBy: uuid("updated_by").references(() => user.id, { onDelete: "set null" }),
  },
  (t) => [
    check(
      "agent_settings_calls_per_day_check",
      sql`${t.callsPerDay} is null or ${t.callsPerDay} between 1 and ${sql.raw(String(AGENT_CALLS_PER_DAY_MAX))}`,
    ),
    check(
      "agent_settings_retention_days_check",
      sql`${t.retentionDays} is null or ${t.retentionDays} between 1 and ${sql.raw(String(AGENT_CALL_RETENTION_DAYS_MAX))}`,
    ),
  ],
);

/**
 * The model the analyst of a workspace uses (ADR 0300). No row: the analyst is off. The key is
 * stored sealed and is opened only to call the provider.
 */
export const analystSettings = pgTable(
  "analyst_settings",
  {
    workspaceId: uuid("workspace_id")
      .primaryKey()
      .references(() => workspace.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    apiKeySealed: text("api_key_sealed").notNull(),
    /** Questions per person in 24 hours. Null: the factory value (`@mixto/core`). */
    questionsPerDay: integer("questions_per_day"),
    updatedAt: updatedAt(),
    updatedBy: uuid("updated_by").references(() => user.id, { onDelete: "set null" }),
  },
  (t) => [
    check(
      "analyst_settings_questions_per_day_check",
      sql`${t.questionsPerDay} is null or ${t.questionsPerDay} between 1 and ${sql.raw(String(ANALYST_QUESTIONS_PER_DAY_MAX))}`,
    ),
  ],
);

/**
 * One question to the model: what it cost and how it ended, and the count the daily limit reads.
 * It never keeps the question, the reply or a value of the data. A turn without outcome is one
 * that did not finish.
 */
export const analystTurn = pgTable(
  "analyst_turn",
  {
    id: uuid("id").primaryKey(),
    workspaceId: workspaceId(),
    userId: uuid("user_id").notNull(),
    pageId: uuid("page_id").notNull(),
    createdAt: createdAt(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    outcome: text("outcome", { enum: ANALYST_TURN_OUTCOMES }),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    costUsd: doublePrecision("cost_usd"),
  },
  (t) => [
    index("analyst_turn_person_idx").on(t.workspaceId, t.userId, t.createdAt.desc()),
    check(
      "analyst_turn_outcome_check",
      sql`${t.outcome} is null or ${t.outcome} in ('ok', 'failed')`,
    ),
  ],
);

/**
 * Una llamada de un agente a una herramienta. Se escribe al empezar (sin `outcome`) y se completa
 * al terminar: una que quedó sin resultado es una que se cortó. Nunca guarda la entrada ni un
 * valor de los datos: solo una huella con llave de lo que se mandó y los identificadores de lo
 * que se leyó. Sobrevive a la autorización y a la persona, que pueden borrarse (por eso no hay
 * llave foránea hacia ellas y el nombre de la autorización se copia).
 */
export const agentCall = pgTable(
  "agent_call",
  {
    id: uuid("id").primaryKey(),
    workspaceId: workspaceId(),
    userId: uuid("user_id"),
    grantId: uuid("grant_id"),
    grantName: text("grant_name"),
    /** Nulo si el agente nombró una herramienta que no existe. */
    tool: text("tool"),
    effect: text("effect"),
    inputFingerprint: text("input_fingerprint").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    outcome: text("outcome", { enum: AGENT_CALL_OUTCOMES }),
    reason: text("reason"),
    durationMs: integer("duration_ms"),
    replyBytes: integer("reply_bytes"),
    rows: integer("rows"),
    cut: boolean("cut"),
    uncertain: boolean("uncertain"),
    sources: jsonb("sources"),
  },
  (t) => [
    index("agent_call_workspace_time_idx").on(t.workspaceId, t.startedAt.desc(), t.id.desc()),
    index("agent_call_started_idx").on(t.startedAt),
    check(
      "agent_call_outcome_check",
      sql`${t.outcome} is null or ${t.outcome} in ('ok', 'denied', 'limited', 'rejected', 'interrupted', 'withheld', 'failed')`,
    ),
    check("agent_call_finished_check", sql`(${t.outcome} is null) = (${t.finishedAt} is null)`),
    check("agent_call_fingerprint_check", sql`${t.inputFingerprint} ~ '^[0-9a-f]{64}$'`),
    check(
      "agent_call_sources_check",
      sql`${t.sources} is null or jsonb_typeof(${t.sources}) = 'array'`,
    ),
  ],
);

/**
 * Las llamadas que no tuvieron turno, sumadas por autorización, herramienta, motivo y minuto.
 * Una fila por cada combinación, nunca una por llamada: un agente en bucle no hace crecer la
 * tabla justo cuando el límite lo frena (ADR 0258).
 */
export const agentCallLimited = pgTable(
  "agent_call_limited",
  {
    workspaceId: workspaceId(),
    /** La autorización o, si la llamada no trae una, la persona. */
    subjectId: uuid("subject_id").notNull(),
    /** Vacío: una herramienta que no existe. */
    tool: text("tool").notNull(),
    reason: text("reason", { enum: AGENT_LIMIT_REASONS }).notNull(),
    minute: timestamp("minute", { withTimezone: true }).notNull(),
    calls: integer("calls").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.subjectId, t.tool, t.reason, t.minute] }),
    index("agent_call_limited_workspace_idx").on(t.workspaceId, t.minute),
    check(
      "agent_call_limited_reason_check",
      sql`${t.reason} in ('per_minute', 'per_day', 'agents_off')`,
    ),
    check("agent_call_limited_calls_check", sql`${t.calls} >= 1`),
  ],
);

/**
 * El tope de 24 horas de cada autorización: una ventana fija que abre la primera llamada y se
 * cuenta con una sola sentencia sobre esta fila, así que dos llamadas a la vez no pasan del tope.
 */
export const agentCallWindow = pgTable(
  "agent_call_window",
  {
    subjectId: uuid("subject_id").primaryKey(),
    workspaceId: workspaceId(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    calls: integer("calls").notNull(),
  },
  (t) => [check("agent_call_window_calls_check", sql`${t.calls} >= 1`)],
);

/** Tema validado. `tokens` es un documento con versión de esquema (ver @mixto/core). */
export const theme = pgTable(
  "theme",
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text("name").notNull(),
    tokens: jsonb("tokens").notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("theme_one_default_idx").on(t.workspaceId).where(sql`${t.isDefault}`),
    uniqueIndex("theme_workspace_name_idx").on(t.workspaceId, t.name),
  ],
);

/**
 * Registro de cambios. Solo inserción: un disparador en la base rechaza UPDATE y DELETE
 * directos (ver la migración 0001). Al borrar un espacio, sus filas se van en cascada.
 * `at` la pone la base (`now()`, el inicio de la transacción), nunca el reloj de un proceso: la
 * lista se ordena por ella y desempata por `id` (ADR 0077).
 */
export const auditLog = pgTable(
  "audit_log",
  {
    id: id(),
    workspaceId: workspaceId(),
    actorId: uuid("actor_id").references(() => user.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    before: jsonb("before"),
    after: jsonb("after"),
    ip: text("ip"),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Sirve a la lista de auditoría: un espacio, su rango de horas y el orden (at, id) de la más
    // nueva a la más vieja, recorrido hacia atrás (ADR 0077). Reemplaza al de (espacio, at), que
    // era su prefijo.
    index("audit_log_workspace_at_id_idx").on(t.workspaceId, t.at, t.id),
    index("audit_log_actor_idx").on(t.actorId),
  ],
);

// ── Tareas programadas ─────────────────────────────────────────────────────────────────

export const job = pgTable(
  "job",
  {
    id: id(),
    /** Opcional: las tareas de la instalación (como el latido) no son de un espacio. */
    workspaceId: uuid("workspace_id").references(() => workspace.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    schedule: text("schedule").notNull(),
    payload: jsonb("payload").notNull().default({}),
    enabled: boolean("enabled").notNull().default(true),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("job_due_idx").on(t.nextRunAt).where(sql`${t.enabled}`),
    // Una tarea de la instalación existe una sola vez por tipo: dos instancias que arrancan a
    // la vez no pueden dejar dos latidos.
    uniqueIndex("job_installation_kind_idx").on(t.kind).where(sql`${t.workspaceId} is null`),
  ],
);

export const JOB_RUN_STATUSES = ["running", "succeeded", "failed"] as const;
export type JobRunStatus = (typeof JOB_RUN_STATUSES)[number];

/** Corrida de una tarea. Una fallida queda como `failed`, nunca como exitosa. */
export const jobRun = pgTable(
  "job_run",
  {
    id: id(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => job.id, { onDelete: "cascade" }),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    status: text("status", { enum: JOB_RUN_STATUSES }).notNull().default("running"),
    error: text("error"),
  },
  (t) => [
    index("job_run_job_started_idx").on(t.jobId, t.startedAt),
    // Para encontrar rápido las corridas que quedaron abiertas (un proceso que se cayó).
    index("job_run_running_idx").on(t.startedAt).where(sql`${t.status} = 'running'`),
    // Una tarea tiene a lo más una corrida abierta: no se pisa consigo misma aunque dos
    // llamadas la tomen casi a la vez.
    uniqueIndex("job_run_one_open_idx").on(t.jobId).where(sql`${t.status} = 'running'`),
    check("job_run_status_check", sql`${t.status} in ('running', 'succeeded', 'failed')`),
    check("job_run_finished_check", sql`(${t.status} = 'running') = (${t.finishedAt} is null)`),
    check("job_run_failed_has_error_check", sql`${t.status} <> 'failed' or ${t.error} is not null`),
  ],
);

// ── Caché compartida ───────────────────────────────────────────────────────────────────

/**
 * Caché de la instalación cuando el adaptador elegido es Postgres. Es de la instalación, no de
 * un espacio: quien guarda una entrada de un espacio pone el espacio en la clave. El valor va
 * como texto JSON, tal cual se guardó, para que leerlo devuelva lo mismo que en memoria.
 */
export const cacheEntry = pgTable(
  "cache_entry",
  {
    key: text("key").primaryKey(),
    value: text("value").notNull(),
    /** Vacío: no vence. */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    updatedAt: updatedAt(),
  },
  (t) => [index("cache_entry_expires_idx").on(t.expiresAt).where(sql`${t.expiresAt} is not null`)],
);

// ── Instalación ────────────────────────────────────────────────────────────────────────

export const appSetting = pgTable("app_setting", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: updatedAt(),
});

// ── Política de caché de resultados (F1, tarea 10, ADR 0041) ──────────────────────────

/** Las tres columnas de una política de caché propia; vacías significan "hereda". */
const cachePolicyColumns = () => ({
  /** `none`, `duration`, `daily_at` o `manual`. Vacía: sin política propia, rige la de arriba. */
  cachePolicy: text("cache_policy"),
  /** Solo con `duration`: cuántos segundos vale un resultado. */
  cacheSeconds: integer("cache_seconds"),
  /** Solo con `daily_at`: la hora del día (`HH:MM`) en la zona horaria del espacio. */
  cacheDailyAt: text("cache_daily_at"),
});

/** La base exige que las tres columnas digan una política entera, o ninguna. */
const cachePolicyCheck = (
  name: string,
  t: { cachePolicy: AnyPgColumn; cacheSeconds: AnyPgColumn; cacheDailyAt: AnyPgColumn },
) =>
  check(
    name,
    // `coalesce`: con la política vacía y un dato suelto las demás condiciones dan "desconocido",
    // y una restricción acepta lo desconocido. Así se rechaza.
    sql`coalesce(
      (${t.cachePolicy} is null and ${t.cacheSeconds} is null and ${t.cacheDailyAt} is null)
      or (${t.cachePolicy} in ('none', 'manual') and ${t.cacheSeconds} is null and ${t.cacheDailyAt} is null)
      or (${t.cachePolicy} = 'duration' and ${t.cacheSeconds} between 1 and 31536000 and ${t.cacheDailyAt} is null)
      or (${t.cachePolicy} = 'daily_at' and ${t.cacheSeconds} is null and ${t.cacheDailyAt} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
      false)`,
  );

// ── Conexiones a fuentes de datos (F1) ────────────────────────────────────────────────

/** Largo máximo del nombre de una conexión. */
export const CONNECTION_NAME_MAX_LENGTH = 100;

/**
 * Una conexión a una fuente de datos: qué conector la atiende y sus datos legibles, en la
 * versión de lo guardado del conector (`settings_version`). Los secretos no van aquí: van
 * sellados en `connection_secret`, uno por campo. El nombre no se repite en el espacio, sin
 * importar mayúsculas.
 */
export const connection = pgTable(
  "connection",
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text("name").notNull(),
    connectorId: text("connector_id").notNull(),
    settingsVersion: integer("settings_version").notNull(),
    /** Solo los campos que el manifiesto no marca como secretos. */
    config: jsonb("config").notNull(),
    /** La última prueba: cuándo y si pasó. Las dos vacías o las dos con valor. */
    lastTestedAt: timestamp("last_tested_at", { withTimezone: true }),
    lastTestOk: boolean("last_test_ok"),
    /**
     * Lo que esta conexión baja de los límites de la instalación (tarea 11). Vacío: queda el
     * techo. Nunca los sube: `narrowLimits` toma el menor. El tiempo vale para las consultas
     * que esperan la respuesta; las de segundo plano tienen su propio techo.
     */
    queryMaxRows: integer("query_max_rows"),
    queryTimeoutSeconds: integer("query_timeout_seconds"),
    queryMaxResultMb: integer("query_max_result_mb"),
    queryMaxReadGb: integer("query_max_read_gb"),
    /** Cuántas consultas corren a la vez contra la conexión, sumando todas las instancias. */
    queryMaxConcurrent: integer("query_max_concurrent"),
    /**
     * Desde cuántos megabytes leídos estimados el motor pide confirmar antes de ejecutar (tarea
     * 30, ADR 0090). Vacío: no pide. No es un límite: con la confirmación, la consulta corre. Que
     * una cuenta cobre depende de su tarifa y no del conector, por eso va con la conexión.
     */
    queryConfirmReadMb: integer("query_confirm_read_mb"),
    /**
     * Qué recibe un agente de los datos de esta conexión (ADR 0271). Vacío: el nivel que fija la
     * instalación, también si después cambia.
     */
    agentOutput: text("agent_output", { enum: AGENT_OUTPUT_LEVELS }),
    /** Con «solo cifras resumidas»: cuántas filas tiene que haber detrás de cada cifra. */
    agentMinRows: integer("agent_min_rows").notNull().default(AGENT_SUMMARY_INITIAL.minRows),
    /** Y de qué columnas recibe el menor y el mayor. */
    agentExtremes: text("agent_extremes", { enum: AGENT_EXTREMES })
      .notNull()
      .default(AGENT_SUMMARY_INITIAL.extremes),
    ...cachePolicyColumns(),
    /**
     * Desde cuándo se está quitando (ADR 0056). Con la marca puesta la conexión ya no existe para
     * nadie: no se lista, no se consulta, y la base rechaza que le creen un dataset, una subida o
     * una tabla. Quitar sus datos del almacén ocurre fuera de toda transacción; si el proceso se
     * cae, la cola termina el borrado a partir de esta marca. La fila se borra al final.
     */
    deletingAt: timestamp("deleting_at", { withTimezone: true }),
    /** Quién pidió el borrado, para la auditoría de quien lo termina. */
    deletingBy: uuid("deleting_by").references(() => user.id, { onDelete: "set null" }),
    /** La última vez que la cola intentó terminarlo: así una conexión que falla no tapa a las demás. */
    deletionTriedAt: timestamp("deletion_tried_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // El nombre de una conexión que se está quitando queda libre: ya no existe para nadie.
    uniqueIndex("connection_workspace_name_idx")
      .on(t.workspaceId, sql`lower(${t.name})`)
      .where(sql`${t.deletingAt} is null`),
    index("connection_deleting_idx").on(t.deletingAt).where(sql`${t.deletingAt} is not null`),
    check(
      "connection_deleting_check",
      sql`${t.deletingAt} is not null or (${t.deletingBy} is null and ${t.deletionTriedAt} is null)`,
    ),
    // Permite que connection_secret apunte a la conexión junto con su espacio.
    unique("connection_workspace_id_unique").on(t.workspaceId, t.id),
    check(
      "connection_name_check",
      sql`char_length(${t.name}) between 1 and ${sql.raw(String(CONNECTION_NAME_MAX_LENGTH))}`,
    ),
    check("connection_settings_version_check", sql`${t.settingsVersion} >= 1`),
    check("connection_config_object_check", sql`jsonb_typeof(${t.config}) = 'object'`),
    cachePolicyCheck("connection_cache_policy_check", t),
    check(
      "connection_last_test_check",
      sql`(${t.lastTestedAt} is null) = (${t.lastTestOk} is null)`,
    ),
    check(
      "connection_query_limits_check",
      sql`coalesce(${t.queryMaxRows}, 1) >= 1 and coalesce(${t.queryTimeoutSeconds}, 1) >= 1 and coalesce(${t.queryMaxResultMb}, 1) >= 1 and coalesce(${t.queryMaxReadGb}, 1) >= 1 and coalesce(${t.queryMaxConcurrent}, 1) >= 1`,
    ),
    check("connection_confirm_read_check", sql`coalesce(${t.queryConfirmReadMb}, 1) >= 1`),
    check(
      "connection_agent_output_check",
      sql`${t.agentOutput} in ('structure', 'aggregates', 'rows')`,
    ),
    check("connection_agent_min_rows_check", sql`${t.agentMinRows} >= 1`),
    check("connection_agent_extremes_check", sql`${t.agentExtremes} in ('none', 'ranges', 'all')`),
  ],
);

/**
 * Un secreto de una conexión, sellado con la caja de los secretos guardados. El contexto del
 * sellado sale de `connectionSecretContext`: lo sellado para un campo no abre en otro, ni en
 * otra conexión, ni en otro espacio. La base solo acepta textos con la forma de un sellado, y
 * `key_id` dice qué llave lo selló, para encontrar lo que falta volver a sellar al rotar.
 */
export const connectionSecret = pgTable(
  "connection_secret",
  {
    workspaceId: workspaceId(),
    connectionId: uuid("connection_id").notNull(),
    field: text("field").notNull(),
    value: text("value").notNull(),
    keyId: text("key_id").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.connectionId, t.field] }),
    foreignKey({
      name: "connection_secret_connection_fk",
      columns: [t.workspaceId, t.connectionId],
      foreignColumns: [connection.workspaceId, connection.id],
    }).onDelete("cascade"),
    index("connection_secret_key_idx").on(t.keyId),
    // Nunca un texto legible: solo la forma `mxs1.<llave>.<número>.<datos>`, y `key_id` es
    // la llave que aparece en ella.
    check(
      "connection_secret_sealed_check",
      sql`${t.value} ~ '^mxs1[.][A-Za-z0-9_-]+[.][A-Za-z0-9_-]+[.][A-Za-z0-9_-]+$' and split_part(${t.value}, '.', 2) = ${t.keyId}`,
    ),
  ],
);

/** El contexto con que se sella un secreto de una conexión. Se arma con datos que no cambian. */
export function connectionSecretContext(
  workspaceId: string,
  connectionId: string,
  field: string,
): string {
  return `workspace/${workspaceId}/connection/${connectionId}/${field}`;
}

// ── Datasets: consultas guardadas con versiones (F1) ──────────────────────────────────

/**
 * Un dataset: una consulta guardada sobre una conexión o sobre otros datasets guardados. Lo que cambia con el tiempo (el texto,
 * los parámetros, el esquema del resultado) vive en sus versiones. `published_version_id` es la
 * que usan las páginas y el agente; vacío mientras nadie publique. Borrar una conexión que tiene
 * datasets está prohibido (sin acción al borrar): primero se mueven o se borran. Se usa "sin
 * acción" y no `RESTRICT` para que borrar el espacio completo, que se lleva los dos, siga
 * funcionando.
 *
 * El nombre no se repite dentro de una carpeta, sin importar mayúsculas.
 */
export const dataset = pgTable(
  "dataset",
  {
    id: id(),
    workspaceId: workspaceId(),
    /**
     * Vacío en un dataset que no consulta una conexión sino otros datasets guardados (F4 tarea 4,
     * ADR 0275): la llave compuesta no revisa nada mientras esté vacío.
     */
    connectionId: uuid("connection_id"),
    name: text("name").notNull(),
    description: text("description"),
    /** Ruta con `/` entre carpetas, ya normalizada; vacía si no está en ninguna. */
    folder: text("folder"),
    publishedVersionId: uuid("published_version_id"),
    /**
     * Aviso de que la fuente entrega otras columnas que las que guardó la versión publicada:
     * un documento `dataset-schema-change` (con su `schemaVersion`). Vacío si calzan. Vale solo
     * mientras la publicada sea la versión que nombra; al publicar otra se ignora.
     */
    schemaChange: jsonb("schema_change"),
    ...cachePolicyColumns(),
    /**
     * Precalentado (ADR 0043): quien lo encendió. La cola recalcula la versión publicada con sus
     * valores por defecto, como esa persona, justo después de que vence. Vacío: apagado. Si la
     * persona deja de ser miembro (o se borra), se salta y queda en el registro.
     */
    /**
     * "Servir y refrescar" (tarea 31, ADR 0111): cuántos segundos después de vencido se entrega lo
     * guardado, marcado como vencido, mientras se refresca en segundo plano. Vacío: nunca se
     * entrega lo vencido (lo de siempre).
     */
    cacheStaleSeconds: integer("cache_stale_seconds"),
    prewarmUserId: uuid("prewarm_user_id").references(() => user.id, { onDelete: "set null" }),
    /** Cuándo toca mirar este dataset de nuevo. Vacío: ya toca. */
    prewarmNextAt: timestamp("prewarm_next_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("dataset_workspace_id_unique").on(t.workspaceId, t.id),
    index("dataset_prewarm_idx").on(t.prewarmNextAt).where(sql`${t.prewarmUserId} is not null`),
    foreignKey({
      name: "dataset_connection_fk",
      columns: [t.workspaceId, t.connectionId],
      foreignColumns: [connection.workspaceId, connection.id],
    }),
    // La versión publicada tiene que ser una versión de este mismo dataset.
    foreignKey({
      name: "dataset_published_version_fk",
      columns: [t.id, t.publishedVersionId],
      foreignColumns: [datasetVersion.datasetId, datasetVersion.id],
    }),
    uniqueIndex("dataset_workspace_folder_name_idx").on(
      t.workspaceId,
      sql`coalesce(lower(${t.folder}), '')`,
      sql`lower(${t.name})`,
    ),
    index("dataset_connection_idx").on(t.connectionId),
    check(
      "dataset_name_check",
      sql`char_length(${t.name}) between 1 and ${sql.raw(String(DATASET_NAME_MAX_LENGTH))}`,
    ),
    check(
      "dataset_description_check",
      sql`${t.description} is null or char_length(${t.description}) <= ${sql.raw(String(DATASET_DESCRIPTION_MAX_LENGTH))}`,
    ),
    check(
      "dataset_folder_check",
      sql`${t.folder} is null or char_length(${t.folder}) between 1 and 300`,
    ),
    cachePolicyCheck("dataset_cache_policy_check", t),
    // De un segundo a siete días.
    check(
      "dataset_cache_stale_check",
      sql`${t.cacheStaleSeconds} is null or ${t.cacheStaleSeconds} between 1 and 604800`,
    ),
    // El aviso es un documento: si está, lleva su versión de esquema (ADR 0005).
    check(
      "dataset_schema_change_check",
      sql`${t.schemaChange} is null or coalesce(jsonb_typeof(${t.schemaChange}) = 'object' and jsonb_typeof(${t.schemaChange} -> 'schemaVersion') = 'number', false)`,
    ),
  ],
);

/**
 * Una versión guardada de un dataset. No cambia nunca: un disparador de la base rechaza todo
 * UPDATE (migración 0010), y un DELETE directo; solo se va con su dataset. La única excepción es
 * `author_id`, que queda vacío al borrar a la persona que la guardó. `number` crece de uno
 * en uno por dataset. `definition` es el documento `dataset-definition` con su versión de esquema.
 * `connector_id` y `connector_version` dicen con qué conector se escribió, para detectar
 * consultas que una actualización del conector podría romper.
 */
export const datasetVersion = pgTable(
  "dataset_version",
  {
    id: id(),
    workspaceId: workspaceId(),
    datasetId: uuid("dataset_id").notNull(),
    number: integer("number").notNull(),
    queryText: text("query_text").notNull(),
    definition: jsonb("definition").notNull(),
    connectorId: text("connector_id"),
    connectorVersion: text("connector_version"),
    authorId: uuid("author_id").references(() => user.id, { onDelete: "set null" }),
    note: text("note"),
    createdAt: createdAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("dataset_version_number_unique").on(t.datasetId, t.number),
    // Permite que otras tablas apunten a una versión junto con su dataset.
    unique("dataset_version_dataset_id_unique").on(t.datasetId, t.id),
    foreignKey({
      name: "dataset_version_dataset_fk",
      columns: [t.workspaceId, t.datasetId],
      foreignColumns: [dataset.workspaceId, dataset.id],
    }).onDelete("cascade"),
    check("dataset_version_number_check", sql`${t.number} >= 1`),
    check(
      "dataset_version_query_check",
      sql`char_length(${t.queryText}) between 1 and ${sql.raw(String(DATASET_QUERY_MAX_LENGTH))}`,
    ),
    check(
      "dataset_version_definition_check",
      sql`coalesce(jsonb_typeof(${t.definition}) = 'object' and jsonb_typeof(${t.definition} -> 'schemaVersion') = 'number', false)`,
    ),
    check(
      "dataset_version_note_check",
      sql`${t.note} is null or char_length(${t.note}) <= ${sql.raw(String(DATASET_NOTE_MAX_LENGTH))}`,
    ),
  ],
);

/**
 * El borrador de una persona sobre un dataset: su copia de trabajo, que solo ella ve y cambia.
 * Es lo único mutable de esta parte. `base_version_id` es la versión de la que partió, para
 * decir si lo publicado cambió desde entonces. `revision` sube con cada cambio: dos pestañas de
 * la misma persona no se pisan sin avisar.
 */
export const datasetDraft = pgTable(
  "dataset_draft",
  {
    workspaceId: workspaceId(),
    datasetId: uuid("dataset_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    baseVersionId: uuid("base_version_id"),
    queryText: text("query_text").notNull(),
    definition: jsonb("definition").notNull(),
    revision: integer("revision").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.datasetId, t.userId] }),
    foreignKey({
      name: "dataset_draft_dataset_fk",
      columns: [t.workspaceId, t.datasetId],
      foreignColumns: [dataset.workspaceId, dataset.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "dataset_draft_base_version_fk",
      columns: [t.datasetId, t.baseVersionId],
      foreignColumns: [datasetVersion.datasetId, datasetVersion.id],
    }),
    check("dataset_draft_revision_check", sql`${t.revision} >= 1`),
    check(
      "dataset_draft_query_check",
      sql`char_length(${t.queryText}) <= ${sql.raw(String(DATASET_QUERY_MAX_LENGTH))}`,
    ),
    check(
      "dataset_draft_definition_check",
      sql`coalesce(jsonb_typeof(${t.definition}) = 'object' and jsonb_typeof(${t.definition} -> 'schemaVersion') = 'number', false)`,
    ),
  ],
);

// ── Páginas (F2, ADR 0159) ─────────────────────────────────────────────────────────────

/**
 * Una página. El documento vive en sus versiones. `published_version_id` es la que ve quien
 * puede ver la página; vacío mientras nadie publique. No hay visibilidad por grupos: hasta F3
 * toda página es del espacio y la protege `page.view` (ADR 0159).
 */
export const page = pgTable(
  "page",
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text("name").notNull(),
    /** La dirección corta, única en el espacio. */
    slug: text("slug").notNull(),
    folder: text("folder"),
    publishedVersionId: uuid("published_version_id"),
    createdBy: uuid("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /**
     * Cuándo se borró (ADR 0252). Una página borrada no se abre, no da datos ni aparece en listas;
     * sus versiones se quedan y se puede restaurar.
     */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("page_workspace_id_unique").on(t.workspaceId, t.id),
    // La dirección es única entre las que no están borradas.
    uniqueIndex("page_workspace_slug_unique")
      .on(t.workspaceId, t.slug)
      .where(sql`${t.deletedAt} is null`),
    // La versión publicada tiene que ser una versión de esta misma página.
    foreignKey({
      name: "page_published_version_fk",
      columns: [t.id, t.publishedVersionId],
      foreignColumns: [pageVersion.pageId, pageVersion.id],
    }),
    check(
      "page_name_check",
      sql`char_length(${t.name}) between 1 and ${sql.raw(String(PAGE_TITLE_NAME_MAX_LENGTH))}`,
    ),
    check(
      "page_slug_check",
      sql`char_length(${t.slug}) between 1 and ${sql.raw(String(PAGE_SLUG_MAX_LENGTH))} and ${t.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`,
    ),
    check(
      "page_folder_check",
      sql`${t.folder} is null or char_length(${t.folder}) between 1 and ${sql.raw(String(PAGE_FOLDER_MAX_LENGTH))}`,
    ),
  ],
);

/**
 * Una versión guardada de una página. No cambia nunca: un disparador rechaza todo UPDATE y todo
 * DELETE directo, igual que en `dataset_version` (migración 0010). `document` es el documento
 * `page` tal como llegó (con su versión de esquema; la conversión es al leer, ADR 0159), y
 * `dataset_ids` son los datasets que declara, para responder «dónde se usa».
 */
export const pageVersion = pgTable(
  "page_version",
  {
    id: id(),
    workspaceId: workspaceId(),
    pageId: uuid("page_id").notNull(),
    number: integer("number").notNull(),
    schemaVersion: integer("schema_version").notNull(),
    document: jsonb("document").notNull(),
    datasetIds: uuid("dataset_ids").array().notNull(),
    authorId: uuid("author_id").references(() => user.id, { onDelete: "set null" }),
    note: text("note"),
    createdAt: createdAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("page_version_number_unique").on(t.pageId, t.number),
    unique("page_version_page_id_unique").on(t.pageId, t.id),
    foreignKey({
      name: "page_version_page_fk",
      columns: [t.workspaceId, t.pageId],
      foreignColumns: [page.workspaceId, page.id],
    }).onDelete("cascade"),
    index("page_version_dataset_ids_idx").using("gin", t.datasetIds),
    check("page_version_number_check", sql`${t.number} >= 1`),
    check(
      "page_version_document_check",
      sql`coalesce(jsonb_typeof(${t.document}) = 'object' and ${t.document} -> 'schemaVersion' = to_jsonb(${t.schemaVersion}), false)`,
    ),
    check(
      "page_version_note_check",
      sql`${t.note} is null or char_length(${t.note}) <= ${sql.raw(String(PAGE_NOTE_MAX_LENGTH))}`,
    ),
  ],
);

// ── Modelos de datos (F5a tarea 3, ADR 0239) ──────────────────────────────────────────

/**
 * Un modelo de datos del espacio. El documento vive en sus versiones. `published_version_id` es la
 * que responde preguntas; vacío mientras nadie publique.
 */
export const dataModel = pgTable(
  "data_model",
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text("name").notNull(),
    description: text("description"),
    publishedVersionId: uuid("published_version_id"),
    createdBy: uuid("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("data_model_workspace_id_unique").on(t.workspaceId, t.id),
    uniqueIndex("data_model_workspace_name_idx").on(t.workspaceId, sql`lower(${t.name})`),
    // La versión publicada tiene que ser una versión de este mismo modelo.
    foreignKey({
      name: "data_model_published_version_fk",
      columns: [t.id, t.publishedVersionId],
      foreignColumns: [dataModelVersion.modelId, dataModelVersion.id],
    }),
    check(
      "data_model_name_check",
      sql`char_length(${t.name}) between 1 and ${sql.raw(String(DATA_MODEL_NAME_MAX_LENGTH))}`,
    ),
    check(
      "data_model_description_check",
      sql`${t.description} is null or char_length(${t.description}) <= ${sql.raw(String(DATA_MODEL_DESCRIPTION_MAX_LENGTH))}`,
    ),
  ],
);

/**
 * Una versión guardada de un modelo. No cambia nunca: un disparador rechaza todo UPDATE y todo
 * DELETE directo, igual que en `dataset_version` (migración 0010). `document` es el documento
 * `data-model` con su versión de esquema (la conversión es al leer) y `dataset_ids` son los
 * datasets de sus tablas, para responder «dónde se usa».
 */
export const dataModelVersion = pgTable(
  "data_model_version",
  {
    id: id(),
    workspaceId: workspaceId(),
    modelId: uuid("model_id").notNull(),
    number: integer("number").notNull(),
    schemaVersion: integer("schema_version").notNull(),
    document: jsonb("document").notNull(),
    datasetIds: uuid("dataset_ids").array().notNull(),
    authorId: uuid("author_id").references(() => user.id, { onDelete: "set null" }),
    note: text("note"),
    createdAt: createdAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("data_model_version_number_unique").on(t.modelId, t.number),
    unique("data_model_version_model_id_unique").on(t.modelId, t.id),
    foreignKey({
      name: "data_model_version_model_fk",
      columns: [t.workspaceId, t.modelId],
      foreignColumns: [dataModel.workspaceId, dataModel.id],
    }).onDelete("cascade"),
    index("data_model_version_dataset_ids_idx").using("gin", t.datasetIds),
    check("data_model_version_number_check", sql`${t.number} >= 1`),
    check(
      "data_model_version_document_check",
      sql`coalesce(jsonb_typeof(${t.document}) = 'object' and ${t.document} -> 'schemaVersion' = to_jsonb(${t.schemaVersion}), false)`,
    ),
    check(
      "data_model_version_note_check",
      sql`${t.note} is null or char_length(${t.note}) <= ${sql.raw(String(DATA_MODEL_NOTE_MAX_LENGTH))}`,
    ),
  ],
);

/** La copia de trabajo de una persona sobre un modelo: solo ella la ve y la cambia. */
export const dataModelDraft = pgTable(
  "data_model_draft",
  {
    workspaceId: workspaceId(),
    modelId: uuid("model_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    baseVersionId: uuid("base_version_id"),
    schemaVersion: integer("schema_version").notNull(),
    document: jsonb("document").notNull(),
    revision: integer("revision").notNull(),
    updatedAt: updatedAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    primaryKey({ name: "data_model_draft_pk", columns: [t.modelId, t.userId] }),
    foreignKey({
      name: "data_model_draft_model_fk",
      columns: [t.workspaceId, t.modelId],
      foreignColumns: [dataModel.workspaceId, dataModel.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "data_model_draft_base_version_fk",
      columns: [t.modelId, t.baseVersionId],
      foreignColumns: [dataModelVersion.modelId, dataModelVersion.id],
    }),
    check("data_model_draft_revision_check", sql`${t.revision} >= 1`),
    check(
      "data_model_draft_document_check",
      sql`coalesce(jsonb_typeof(${t.document}) = 'object' and ${t.document} -> 'schemaVersion' = to_jsonb(${t.schemaVersion}), false)`,
    ),
  ],
);

/**
 * La marca de verificada de una medida: qué versión del modelo se miró, con qué versión publicada
 * de cada dataset (`dataset_versions`, `{datasetId: versionId}`) y con qué ajustes del espacio
 * (`workspace_settings`). Si lo publicado o el espacio de hoy calculan otra cosa, la marca queda
 * «por revisar»: se compara al leer, nada la apaga a mano. Una marca sin ajustes anotados es
 * anterior a que se guardaran, y también queda por revisar.
 */
export const dataModelVerification = pgTable(
  "data_model_verification",
  {
    workspaceId: workspaceId(),
    modelId: uuid("model_id").notNull(),
    measure: text("measure").notNull(),
    versionId: uuid("version_id").notNull(),
    datasetVersions: jsonb("dataset_versions").notNull(),
    workspaceSettings: jsonb("workspace_settings"),
    verifiedBy: uuid("verified_by").references(() => user.id, { onDelete: "set null" }),
    verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t): PgTableExtraConfigValue[] => [
    primaryKey({ name: "data_model_verification_pk", columns: [t.modelId, t.measure] }),
    foreignKey({
      name: "data_model_verification_model_fk",
      columns: [t.workspaceId, t.modelId],
      foreignColumns: [dataModel.workspaceId, dataModel.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "data_model_verification_version_fk",
      columns: [t.modelId, t.versionId],
      foreignColumns: [dataModelVersion.modelId, dataModelVersion.id],
    }),
    check(
      "data_model_verification_datasets_check",
      sql`coalesce(jsonb_typeof(${t.datasetVersions}) = 'object', false)`,
    ),
    check(
      "data_model_verification_settings_check",
      sql`${t.workspaceSettings} is null or jsonb_typeof(${t.workspaceSettings}) = 'object'`,
    ),
  ],
);

// ── Reglas de comparación (F2, ADR 0162) ───────────────────────────────────────────────

/**
 * Una regla de comparación con nombre, por espacio. Las páginas la nombran por `name`, que no
 * cambia. `document` es el documento `comparison-rule` con su versión de esquema. `revision` sube
 * con cada cambio: quien cambia dice cuál vio. El calendario va dentro del documento y no es una
 * clave foránea a propósito: borrar su dataset deja la regla con un error, no la borra.
 */
export const comparisonRule = pgTable(
  "comparison_rule",
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text("name").notNull(),
    schemaVersion: integer("schema_version").notNull(),
    document: jsonb("document").notNull(),
    revision: integer("revision").notNull().default(1),
    createdBy: uuid("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("comparison_rule_workspace_name_unique").on(t.workspaceId, t.name),
    check(
      "comparison_rule_name_check",
      sql`${t.name} ~ ${sql.raw(`'${PAGE_NAME_PATTERN.source}'`)}`,
    ),
    check("comparison_rule_revision_check", sql`${t.revision} >= 1`),
    check(
      "comparison_rule_document_check",
      sql`coalesce(jsonb_typeof(${t.document}) = 'object' and ${t.document} -> 'schemaVersion' = to_jsonb(${t.schemaVersion}), false)`,
    ),
  ],
);

// ── Estado de cada persona en una página (F2, ADR 0178) ───────────────────────────────

/**
 * The pages a person marked as favorite (ADR 0299): at most one row per person and page, theirs
 * alone. It goes with the page and with the person. It grants nothing: who sees the page is
 * decided apart, every time.
 */
export const userPageFavorite = pgTable(
  "user_page_favorite",
  {
    workspaceId: workspaceId(),
    pageId: uuid("page_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    primaryKey({ name: "user_page_favorite_pk", columns: [t.pageId, t.userId] }),
    // The page belongs to the same space the row names.
    foreignKey({
      name: "user_page_favorite_page_fk",
      columns: [t.workspaceId, t.pageId],
      foreignColumns: [page.workspaceId, page.id],
    }).onDelete("cascade"),
    index("user_page_favorite_user_idx").on(t.userId),
  ],
);

/**
 * Lo que una persona recuerda de una página: a lo más una fila por persona y página. `document` es
 * el documento `page-state` con su versión de esquema: el último valor que eligió en cada variable
 * marcada con `remember`. Se va con la página y con la persona. No es un permiso: quién ve la
 * página se decide aparte, cada vez.
 */
export const userPageState = pgTable(
  "user_page_state",
  {
    workspaceId: workspaceId(),
    pageId: uuid("page_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    schemaVersion: integer("schema_version").notNull(),
    document: jsonb("document").notNull(),
    updatedAt: updatedAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    primaryKey({ name: "user_page_state_pk", columns: [t.pageId, t.userId] }),
    // La página es del mismo espacio que dice la fila.
    foreignKey({
      name: "user_page_state_page_fk",
      columns: [t.workspaceId, t.pageId],
      foreignColumns: [page.workspaceId, page.id],
    }).onDelete("cascade"),
    index("user_page_state_user_idx").on(t.userId),
    check(
      "user_page_state_document_check",
      sql`coalesce(jsonb_typeof(${t.document}) = 'object' and ${t.document} -> 'schemaVersion' = to_jsonb(${t.schemaVersion}), false)`,
    ),
  ],
);

// ── Turnos de la app (ADR 0067) ────────────────────────────────────────────────────────

/**
 * Esquema de los turnos de la app: tablas sin datos que solo sirven para tomarlas con `lock table`.
 * Nadie más tiene permisos sobre este esquema (ni siquiera uso), así que ningún otro rol de la base
 * puede nombrar sus tablas ni tomarlas: un candado de número suelto lo toma cualquiera, y una tabla
 * de `public` la alcanza cualquier sesión con `prepare`. No es una excepción a las convenciones de
 * arriba por descuido: la tabla no guarda nada, así que no lleva `workspace_id`.
 */
export const turnsSchema = pgSchema("mixto_turns");

/**
 * El turno del primer arranque (`apps/web/src/server/setup.ts`). Nunca tiene filas: quien crea al
 * primer usuario toma `lock table … in exclusive mode` sobre ella en la misma transacción.
 */
export const firstOwnerTurn = turnsSchema.table("first_owner_turn", {
  id: smallint("id").primaryKey(),
});

// ── Historial de consultas ─────────────────────────────────────────────────────────────

/** Desde dónde se pide una consulta que devuelve un resultado. */
export const QUERY_ORIGINS = ["editor", "page", "agent", "prewarm"] as const;
export type QueryOrigin = (typeof QUERY_ORIGINS)[number];

/**
 * De dónde viene una ejecución del historial. Además de las que devuelven un resultado está el
 * refresco de un dataset guardado (ADR 0269), que lo copia al almacén y no se lo entrega a nadie.
 */
export const QUERY_RUN_ORIGINS = [...QUERY_ORIGINS, "refresh"] as const;
export type QueryRunOrigin = (typeof QUERY_RUN_ORIGINS)[number];

export const QUERY_RUN_STATUSES = ["succeeded", "failed", "cancelled"] as const;
export type QueryRunStatus = (typeof QUERY_RUN_STATUSES)[number];

/** Por qué se cortó un resultado que se devolvió truncado. */
export const QUERY_RUN_TRUNCATIONS = ["rows", "result_size"] as const;

/**
 * Una fila por ejecución de una consulta, haya resultado o no: quién, desde dónde, qué conjunto
 * de datos o qué conexión, cuánto tardó, cuánto leyó y devolvió, si vino de caché y el error.
 * Nunca guarda los valores de los parámetros ni las filas: de los valores queda solo su huella,
 * firmada con una llave del servidor para que no se puedan adivinar desde la base.
 */
export const queryRun = pgTable(
  "query_run",
  {
    id: id(),
    workspaceId: workspaceId(),
    userId: uuid("user_id").references(() => user.id, { onDelete: "set null" }),
    origin: text("origin", { enum: QUERY_RUN_ORIGINS }).notNull(),
    connectionId: uuid("connection_id").references(() => connection.id, { onDelete: "set null" }),
    /** El dataset, vacío en una consulta suelta. */
    datasetId: uuid("dataset_id").references(() => dataset.id, { onDelete: "set null" }),
    /** El número de la versión que corrió; vacío si corrió un borrador. */
    datasetVersion: integer("dataset_version"),
    /** Huella de los valores y de las variables de contexto que usó la consulta. */
    paramsHash: text("params_hash"),
    status: text("status", { enum: QUERY_RUN_STATUSES }).notNull(),
    fromCache: boolean("from_cache").notNull().default(false),
    durationMs: integer("duration_ms").notNull(),
    rowCount: integer("row_count"),
    truncatedBy: text("truncated_by", { enum: QUERY_RUN_TRUNCATIONS }),
    resultBytes: integer("result_bytes"),
    bytesRead: bigint("bytes_read", { mode: "number" }),
    /** El código del error de la app (`source_error`, `validation_failed`, `internal`). */
    errorCode: text("error_code"),
    /** La clase del error de la fuente, para contar y filtrar sin leer `error`. */
    errorClass: text("error_class"),
    /**
     * El error completo: el de la fuente con su mensaje original (`toSourceErrorData`), o el
     * motivo de un error de la app. Solo lo lee quien puede ver el historial.
     */
    error: jsonb("error"),
    /**
     * Lo estimado llegó al umbral de aviso de la conexión y la consulta corrió sin que nadie la
     * confirmara, porque no había quién: la pidió el precalentado (ADR 0090). Lo que pide una
     * persona sobre el umbral no corre sin su confirmación, y aquí queda en falso.
     */
    readUnconfirmed: boolean("read_unconfirmed").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    index("query_run_workspace_created_idx").on(t.workspaceId, t.createdAt),
    index("query_run_dataset_created_idx")
      .on(t.datasetId, t.createdAt)
      .where(sql`${t.datasetId} is not null`),
    check(
      "query_run_origin_check",
      sql`${t.origin} in ('editor', 'page', 'agent', 'prewarm', 'refresh')`,
    ),
    check("query_run_status_check", sql`${t.status} in ('succeeded', 'failed', 'cancelled')`),
    check(
      "query_run_truncated_by_check",
      sql`${t.truncatedBy} is null or ${t.truncatedBy} in ('rows', 'result_size')`,
    ),
    // No exige el dataset junto al número: al borrar el dataset la fila queda sin él y conserva
    // la versión que corrió. Exigirlo impedía borrar un dataset que ya se había ejecutado.
    check("query_run_dataset_check", sql`${t.datasetVersion} is null or ${t.datasetVersion} >= 1`),
    check("query_run_failed_check", sql`(${t.status} = 'failed') = (${t.errorCode} is not null)`),
    check(
      "query_run_counts_check",
      sql`${t.durationMs} >= 0 and coalesce(${t.rowCount}, 0) >= 0 and coalesce(${t.resultBytes}, 0) >= 0 and coalesce(${t.bytesRead}, 0) >= 0`,
    ),
  ],
);

/**
 * Lo que la limpieza borró del historial de un espacio en un día (ADR 0116). La auditoría es solo
 * inserción, así que la fila `query_run.pruned` del día no se puede ir sumando: las sumas viven
 * aquí, y la limpieza escribe la fila de auditoría cuando el día termina, borrando esta fila en
 * la misma transacción. El día es la fecha del calendario en la zona horaria del espacio.
 */
export const queryRunPruneDay = pgTable(
  "query_run_prune_day",
  {
    workspaceId: workspaceId(),
    /** Fecha del calendario del espacio (`AAAA-MM-DD`). */
    day: date("day", { mode: "string" }).notNull(),
    /** Filas del historial borradas ese día. La suma la hace la base, no la app. */
    runs: integer("runs").notNull(),
    firstAt: timestamp("first_at", { withTimezone: true }).notNull(),
    lastAt: timestamp("last_at", { withTimezone: true }).notNull(),
    /** El corte de la última limpieza del día: se borró lo anterior a esta hora. */
    lastOlderThan: timestamp("last_older_than", { withTimezone: true }).notNull(),
    retentionDays: integer("retention_days").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.day] }),
    check("query_run_prune_day_runs_check", sql`${t.runs} >= 1`),
  ],
);

// ── Acceso a datos por fila y columna (F1, ADR 0032) ───────────────────────────────────

/**
 * Un atributo de usuario del espacio: un dato con nombre (una región, una lista de sucursales)
 * que se le da a personas y grupos, y con el que las políticas de fila deciden qué filas ve cada
 * quien. `key` no cambia: las políticas apuntan al atributo por su id, y la llave de caché no
 * lleva ninguno de los dos.
 */
export const userAttribute = pgTable(
  "user_attribute",
  {
    id: id(),
    workspaceId: workspaceId(),
    key: text("key").notNull(),
    valueType: text("value_type", { enum: USER_ATTRIBUTE_TYPES }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("user_attribute_workspace_key_idx").on(t.workspaceId, t.key),
    // Permite que los valores y las políticas apunten al atributo junto con su espacio.
    unique("user_attribute_workspace_id_unique").on(t.workspaceId, t.id),
    check("user_attribute_key_check", sql`${t.key} ~ '^[a-z][a-z0-9_]{0,39}$'`),
    check("user_attribute_type_check", sql`${t.valueType} in ('text', 'number')`),
  ],
);

/**
 * Un valor de un atributo para una persona o para un grupo (uno de los dos, nunca ambos). El
 * comodín "todos" es una fila con `is_all` y sin valor. La base exige que la persona sea miembro
 * del espacio y que el grupo y el atributo sean de ese espacio; al quitar a la persona o borrar
 * el grupo, sus valores se van con ellos.
 */
export const userAttributeValue = pgTable(
  "user_attribute_value",
  {
    id: id(),
    workspaceId: workspaceId(),
    attributeId: uuid("attribute_id").notNull(),
    userId: uuid("user_id"),
    groupId: uuid("group_id"),
    isAll: boolean("is_all").notNull().default(false),
    /** El valor en la forma única de su tipo. Vacío en la fila del comodín. */
    value: text("value"),
    createdAt: createdAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    foreignKey({
      name: "user_attribute_value_attribute_fk",
      columns: [t.workspaceId, t.attributeId],
      foreignColumns: [userAttribute.workspaceId, userAttribute.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "user_attribute_value_member_fk",
      columns: [t.workspaceId, t.userId],
      foreignColumns: [member.workspaceId, member.userId],
    }).onDelete("cascade"),
    foreignKey({
      name: "user_attribute_value_group_fk",
      columns: [t.workspaceId, t.groupId],
      foreignColumns: [group.workspaceId, group.id],
    }).onDelete("cascade"),
    // Un valor no se repite para la misma persona ni para el mismo grupo. El comodín cuenta
    // como un valor más (el vacío), así que tampoco se repite.
    uniqueIndex("user_attribute_value_user_idx")
      .on(t.attributeId, t.userId, sql`coalesce(${t.value}, '')`)
      .where(sql`${t.userId} is not null`),
    uniqueIndex("user_attribute_value_group_idx")
      .on(t.attributeId, t.groupId, sql`coalesce(${t.value}, '')`)
      .where(sql`${t.groupId} is not null`),
    index("user_attribute_value_workspace_user_idx").on(t.workspaceId, t.userId),
    index("user_attribute_value_workspace_group_idx").on(t.workspaceId, t.groupId),
    check(
      "user_attribute_value_subject_check",
      sql`(${t.userId} is null) <> (${t.groupId} is null)`,
    ),
    check(
      "user_attribute_value_value_check",
      sql`(${t.isAll} and ${t.value} is null) or (not ${t.isAll} and ${t.value} is not null and char_length(${t.value}) between 1 and ${sql.raw(String(USER_ATTRIBUTE_VALUE_MAX_LENGTH))})`,
    ),
  ],
);

/**
 * Una política de fila de un dataset: la columna del resultado tiene que estar entre los valores
 * del atributo. Vive en el dataset y no en sus versiones: publicar otra versión, o volver a una
 * anterior, no la quita. Un atributo que una política usa no se puede borrar (sin acción al
 * borrar, para que borrar el espacio completo siga funcionando).
 */
export const datasetRowPolicy = pgTable(
  "dataset_row_policy",
  {
    id: id(),
    workspaceId: workspaceId(),
    datasetId: uuid("dataset_id").notNull(),
    /** Nombre de la columna en el resultado, tal como lo da la fuente. */
    columnName: text("column_name").notNull(),
    attributeId: uuid("attribute_id").notNull(),
    operator: text("operator", { enum: ROW_POLICY_OPERATORS }).notNull(),
    createdAt: createdAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    foreignKey({
      name: "dataset_row_policy_dataset_fk",
      columns: [t.workspaceId, t.datasetId],
      foreignColumns: [dataset.workspaceId, dataset.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "dataset_row_policy_attribute_fk",
      columns: [t.workspaceId, t.attributeId],
      foreignColumns: [userAttribute.workspaceId, userAttribute.id],
    }),
    uniqueIndex("dataset_row_policy_rule_idx").on(t.datasetId, t.columnName, t.attributeId),
    index("dataset_row_policy_attribute_idx").on(t.attributeId),
    check("dataset_row_policy_operator_check", sql`${t.operator} in ('in')`),
    check(
      "dataset_row_policy_column_check",
      sql`char_length(${t.columnName}) between 1 and ${sql.raw(String(ACCESS_COLUMN_NAME_MAX_LENGTH))}`,
    ),
  ],
);

/**
 * La clase de una columna del resultado de un dataset cuando no es normal: sensible u oculta.
 * Igual que la política de fila, vive en el dataset y no en sus versiones.
 */
export const datasetColumnClass = pgTable(
  "dataset_column_class",
  {
    workspaceId: workspaceId(),
    datasetId: uuid("dataset_id").notNull(),
    columnName: text("column_name").notNull(),
    class: text("class", { enum: PROTECTED_COLUMN_CLASSES }).notNull(),
    createdAt: createdAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    primaryKey({ columns: [t.datasetId, t.columnName] }),
    foreignKey({
      name: "dataset_column_class_dataset_fk",
      columns: [t.workspaceId, t.datasetId],
      foreignColumns: [dataset.workspaceId, dataset.id],
    }).onDelete("cascade"),
    check("dataset_column_class_class_check", sql`${t.class} in ('sensitive', 'hidden')`),
    check(
      "dataset_column_class_column_check",
      sql`char_length(${t.columnName}) between 1 and ${sql.raw(String(ACCESS_COLUMN_NAME_MAX_LENGTH))}`,
    ),
  ],
);

// ── Materializaciones ──────────────────────────────────────────────────────────────────

/**
 * Cómo quedó la última carga de una materialización:
 * - `loading`: hay una carga en curso (`load_id`, desde `load_started_at`).
 * - `ready`: la última carga terminó bien.
 * - `failed`: la última carga falló (`error`). Si alguna anterior terminó bien, sus datos siguen
 *   en el almacén y se siguen consultando (`refreshed_at` no está vacío).
 */
export const MATERIALIZATION_STATUSES = ["loading", "ready", "failed"] as const;
export type MaterializationStatus = (typeof MATERIALIZATION_STATUSES)[number];

/**
 * Una tabla del almacén de materialización (ADR 0033): las filas de una fuente que no ejecuta
 * consultas, copiadas para consultarlas con SQL. Aquí va lo que se sabe de ella; los datos viven
 * en el almacén, en el lugar de su espacio, que un rol aislado lee.
 *
 * `table_name` es el nombre con que se escribe en la consulta, y no se repite en el espacio.
 * `columns` es el documento `materialization-columns` con su versión de esquema; junto con
 * `row_count` y `refreshed_at` describe los datos que se consultan hoy, y los tres quedan vacíos
 * hasta que termina la primera carga. Borrar una conexión que tiene materializaciones está
 * prohibido (sin acción al borrar): primero se quitan, y con ellas sus tablas del almacén.
 */
export const materialization = pgTable(
  "materialization",
  {
    id: id(),
    workspaceId: workspaceId(),
    connectionId: uuid("connection_id").notNull(),
    tableName: text("table_name").notNull(),
    status: text("status", { enum: MATERIALIZATION_STATUSES }).notNull(),
    columns: jsonb("columns"),
    rowCount: bigint("row_count", { mode: "number" }),
    /** La huella del origen, para saber si cambió: el resumen de un archivo, una etiqueta. */
    sourceFingerprint: text("source_fingerprint"),
    /** Cuándo terminó de cargarse lo que se consulta hoy. */
    refreshedAt: timestamp("refreshed_at", { withTimezone: true }),
    /** La carga en curso o la última que se intentó. */
    loadId: uuid("load_id"),
    loadStartedAt: timestamp("load_started_at", { withTimezone: true }),
    /** Por qué falló la última carga: el error de la fuente o el motivo de la app. */
    error: jsonb("error"),
    /**
     * Cómo se leyó de su fuente lo que se consulta hoy: el documento `resource-load` con su versión
     * de esquema (ADR 0091). Lo tiene la tabla que se cargó desde un recurso del conector (una
     * API), para poder refrescarla igual a mano; una tabla de archivos no (su origen es la subida,
     * `file_upload.load`). Se escribe junto con `columns` cuando una carga termina bien, y una
     * carga que falla no lo cambia: describe los datos que se consultan, salvo en la ventana entre
     * que el almacén cambia la tabla y la fila pasa a `ready` (ADR 0091, "Lo que esto supone").
     */
    resourceLoad: jsonb("resource_load"),
    createdBy: uuid("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    uniqueIndex("materialization_workspace_table_idx").on(t.workspaceId, t.tableName),
    index("materialization_connection_idx").on(t.workspaceId, t.connectionId),
    foreignKey({
      name: "materialization_connection_fk",
      columns: [t.workspaceId, t.connectionId],
      foreignColumns: [connection.workspaceId, connection.id],
    }),
    check("materialization_status_check", sql`${t.status} in ('loading', 'ready', 'failed')`),
    check(
      "materialization_table_name_check",
      sql`octet_length(${t.tableName}) between 1 and ${sql.raw(String(MATERIALIZATION_NAME_MAX_BYTES))}`,
    ),
    // Los datos que se consultan hoy se describen enteros o no se describen.
    check(
      "materialization_loaded_check",
      sql`(${t.refreshedAt} is null) = (${t.columns} is null) and (${t.refreshedAt} is null) = (${t.rowCount} is null)`,
    ),
    check(
      "materialization_columns_check",
      sql`${t.columns} is null or coalesce(jsonb_typeof(${t.columns}) = 'object' and jsonb_typeof(${t.columns} -> 'schemaVersion') = 'number', false)`,
    ),
    check("materialization_row_count_check", sql`coalesce(${t.rowCount}, 0) >= 0`),
    check(
      "materialization_fingerprint_check",
      sql`${t.sourceFingerprint} is null or char_length(${t.sourceFingerprint}) between 1 and ${sql.raw(String(MATERIALIZATION_FINGERPRINT_MAX_LENGTH))}`,
    ),
    check(
      "materialization_load_check",
      sql`(${t.loadId} is null) = (${t.loadStartedAt} is null) and (${t.status} <> 'loading' or ${t.loadId} is not null)`,
    ),
    check("materialization_failed_check", sql`(${t.status} = 'failed') = (${t.error} is not null)`),
    // Lo que se leyó es de los datos que se consultan: sin carga terminada no hay con qué describirla.
    check(
      "materialization_resource_load_check",
      sql`${t.resourceLoad} is null or (${t.refreshedAt} is not null and coalesce(jsonb_typeof(${t.resourceLoad}) = 'object' and jsonb_typeof(${t.resourceLoad} -> 'schemaVersion') = 'number', false))`,
    ),
  ],
);

// ── Datasets guardados (F4, ADR 0269) ──────────────────────────────────────────────────

/**
 * Una copia del resultado de un dataset en el almacén. Los datos viven en la tabla del almacén que
 * lleva este `id`, en el lugar de los datasets guardados del espacio; aquí va lo que se sabe de
 * ella. Una copia no cambia: cada refresco escribe una nueva, y la fila nace en la misma
 * transacción en que su tabla queda a la vista.
 *
 * `fingerprint` dice de qué salió: la versión, la conexión y lo que la consulta usó del espacio. La
 * copia vale solo mientras eso siga igual. `retired_at` es cuándo dejó de usarse: desde ahí la
 * limpieza quita la tabla y después la fila. Si se borra el dataset, la fila queda sin él hasta que
 * la limpieza quite su tabla; borrarla antes dejaría la tabla sin nadie que sepa de ella.
 */
export const datasetCopy = pgTable(
  "dataset_copy",
  {
    id: id(),
    workspaceId: workspaceId(),
    datasetId: uuid("dataset_id").references(() => dataset.id, { onDelete: "set null" }),
    /** La versión publicada que se corrió. */
    datasetVersion: integer("dataset_version").notNull(),
    fingerprint: text("fingerprint").notNull(),
    /** Las columnas, como el documento `materialization-columns` con su versión de esquema. */
    columns: jsonb("columns").notNull(),
    /** La columna con la posición de cada fila, para devolverlas en el orden de la consulta. */
    positionColumn: text("position_column").notNull(),
    rowCount: bigint("row_count", { mode: "number" }).notNull(),
    bytes: bigint("bytes", { mode: "number" }).notNull(),
    /**
     * Cuándo se empezó a leer la fuente: los datos son, a lo más, de ese momento. En un dataset que
     * lee de otros, el momento de la más vieja de las copias de las que salió.
     */
    readAt: timestamp("read_at", { withTimezone: true }).notNull(),
    /**
     * Solo en un dataset que lee de otros: de qué copias salió, como el documento
     * `saved-copy-inputs` con su versión de esquema. Con esto se sabe si quedó atrás.
     */
    inputs: jsonb("inputs"),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    // Para que un dataset solo pueda nombrar una copia suya.
    unique("dataset_copy_dataset_id_unique").on(t.datasetId, t.id),
    index("dataset_copy_workspace_idx").on(t.workspaceId),
    check("dataset_copy_version_check", sql`${t.datasetVersion} >= 1`),
    check("dataset_copy_counts_check", sql`${t.rowCount} >= 0 and ${t.bytes} >= 0`),
    check("dataset_copy_fingerprint_check", sql`char_length(${t.fingerprint}) between 1 and 200`),
    check(
      "dataset_copy_position_check",
      sql`octet_length(${t.positionColumn}) between 1 and ${sql.raw(String(MATERIALIZATION_NAME_MAX_BYTES))}`,
    ),
    check(
      "dataset_copy_inputs_check",
      sql`${t.inputs} is null or coalesce(jsonb_typeof(${t.inputs}) = 'object' and jsonb_typeof(${t.inputs} -> 'schemaVersion') = 'number', false)`,
    ),
    check(
      "dataset_copy_columns_check",
      sql`coalesce(jsonb_typeof(${t.columns}) = 'object' and jsonb_typeof(${t.columns} -> 'schemaVersion') = 'number', false)`,
    ),
  ],
);

/**
 * Cómo se guarda un dataset: si está en modo guardado, lo que eligió quien lo edita, la copia que
 * se lee hoy y cómo va el refresco. Sin fila, el dataset se consulta en vivo, como siempre.
 *
 * `copy_id` cambia en la misma transacción en que la tabla nueva queda a la vista. Un refresco que
 * falla solo toca `failed_at` y `error`: la copia de antes sigue siendo la que se lee.
 *
 * `load_id` es el refresco en curso. Uno que se cayó sin avisar deja de contar en
 * `load_expires_at`, que se fija al empezar: así un cambio en los plazos de la instalación no le
 * quita el turno a uno que sigue vivo.
 */
export const datasetSaved = pgTable(
  "dataset_saved",
  {
    datasetId: uuid("dataset_id").primaryKey(),
    workspaceId: workspaceId(),
    enabled: boolean("enabled").notNull(),
    /** Lo más que puede tener la copia. Vacío: el tope de la instalación. */
    maxRows: bigint("max_rows", { mode: "number" }),
    maxBytes: bigint("max_bytes", { mode: "number" }),
    /** Cada cuánto se espera que esté al día. Vacío: no se declara, y nunca se marca atrasado. */
    expectedSeconds: bigint("expected_seconds", { mode: "number" }),
    fallback: text("fallback", { enum: SAVED_DATASET_FALLBACKS }).notNull(),
    copyId: uuid("copy_id"),
    loadId: uuid("load_id"),
    loadStartedAt: timestamp("load_started_at", { withTimezone: true }),
    loadExpiresAt: timestamp("load_expires_at", { withTimezone: true }),
    /** Cuándo falló el último refresco y por qué. Vacíos si el último terminó bien. */
    failedAt: timestamp("failed_at", { withTimezone: true }),
    error: jsonb("error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    foreignKey({
      name: "dataset_saved_dataset_fk",
      columns: [t.workspaceId, t.datasetId],
      foreignColumns: [dataset.workspaceId, dataset.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "dataset_saved_copy_fk",
      columns: [t.datasetId, t.copyId],
      foreignColumns: [datasetCopy.datasetId, datasetCopy.id],
    }),
    index("dataset_saved_copy_idx").on(t.copyId).where(sql`${t.copyId} is not null`),
    check(
      "dataset_saved_limits_check",
      sql`(${t.maxRows} is null or ${t.maxRows} >= 1) and (${t.maxBytes} is null or ${t.maxBytes} >= 1)`,
    ),
    check(
      "dataset_saved_expected_check",
      sql`${t.expectedSeconds} is null or ${t.expectedSeconds} >= 1`,
    ),
    check("dataset_saved_fallback_check", sql`${t.fallback} in ('source', 'unavailable')`),
    check(
      "dataset_saved_load_check",
      sql`(${t.loadId} is null) = (${t.loadStartedAt} is null) and (${t.loadId} is null) = (${t.loadExpiresAt} is null)`,
    ),
    check("dataset_saved_failed_check", sql`(${t.failedAt} is null) = (${t.error} is null)`),
    // Apagado no sirve ninguna copia.
    check("dataset_saved_copy_check", sql`${t.enabled} or ${t.copyId} is null`),
  ],
);

// ── Archivos subidos ───────────────────────────────────────────────────────────────────

/**
 * Cómo va un archivo que sube una persona:
 * - `uploading`: faltan trozos. Se sube por trozos, cada uno en su petición.
 * - `stored`: están todos los trozos, el tamaño coincide y se calculó su huella (`sha256`). Ya se
 *   puede leer, mostrar su vista previa y cargarlo.
 */
export const FILE_UPLOAD_STATUSES = ["uploading", "stored"] as const;
export type FileUploadStatus = (typeof FILE_UPLOAD_STATUSES)[number];

/** Tipo de entrada pendiente de recolección en el almacén de archivos (ADR 0052). */
export const FILE_UPLOAD_GC_KINDS = ["object", "folder"] as const;
export type FileUploadGcKind = (typeof FILE_UPLOAD_GC_KINDS)[number];

/**
 * Un archivo que subió una persona a una conexión de una fuente de archivos (ADR 0040). Los
 * bytes viven en el almacén de archivos de la instalación, en trozos bajo
 * `uploads/<espacio>/<subida>/`; aquí va lo que se sabe de ellos. `load` es el documento
 * `file-load` con cómo se leyó la última vez que se cargó, y `table_name` la tabla del almacén de
 * materialización que quedó con él: los dos van juntos o ninguno. Se va con su conexión.
 */
export const fileUpload = pgTable(
  "file_upload",
  {
    id: id(),
    workspaceId: workspaceId(),
    connectionId: uuid("connection_id").notNull(),
    /** El nombre con que se subió, solo para mostrar. */
    fileName: text("file_name").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    partSize: integer("part_size").notNull(),
    partCount: integer("part_count").notNull(),
    status: text("status", { enum: FILE_UPLOAD_STATUSES }).notNull(),
    /** La huella del contenido entero, en hexadecimal. Va con el estado `stored`. */
    sha256: text("sha256"),
    load: jsonb("load"),
    tableName: text("table_name"),
    /**
     * Hasta cuándo está protegida una subida `stored` mientras la vista previa o una carga la
     * leen (ADR 0052). Vacío cuando nadie la lee (`lease_count = 0`); si el proceso
     * se cae sin soltarla, vence sola pasado este momento.
     */
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    /** Cuántas lecturas activas protegen hoy este archivo; 0 si y solo si `lease_until` está vacío. */
    leaseCount: integer("lease_count").notNull().default(0),
    /**
     * Momento en que la limpieza o el descarte marcó esta subida como "en descarte": desde aquí
     * ningún `putPart`, `completeUpload`, `previewUpload` ni `loadUpload` entra, y si el proceso
     * se cae a medio borrar la pasada siguiente sigue desde esta marca.
     */
    discardingAt: timestamp("discarding_at", { withTimezone: true }),
    /** Dueño temporal del borrado fuera de transacción, para que dos barridos no se pisen. */
    claimId: uuid("claim_id"),
    /** Hasta cuándo vale `claim_id`; si el proceso muere, vence solo y otro barrido sigue. */
    claimUntil: timestamp("claim_until", { withTimezone: true }),
    /** Cuántas veces seguidas falló la limpieza al borrar sus trozos. */
    cleanupAttempts: integer("cleanup_attempts").notNull().default(0),
    /** Desde cuándo puede volver a intentarse su limpieza tras una falla; vacío si nunca falló. */
    cleanupNextAt: timestamp("cleanup_next_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    unique("file_upload_workspace_id_unique").on(t.workspaceId, t.id),
    index("file_upload_connection_idx").on(t.workspaceId, t.connectionId),
    index("file_upload_table_idx").on(t.workspaceId, t.tableName),
    index("file_upload_sweep_idx")
      .on(t.cleanupNextAt, t.createdAt)
      .where(sql`${t.tableName} is null`),
    foreignKey({
      name: "file_upload_connection_fk",
      columns: [t.workspaceId, t.connectionId],
      foreignColumns: [connection.workspaceId, connection.id],
    }).onDelete("cascade"),
    check("file_upload_status_check", sql`${t.status} in ('uploading', 'stored')`),
    check(
      "file_upload_name_check",
      sql`char_length(${t.fileName}) between 1 and ${sql.raw(String(FILE_UPLOAD_NAME_MAX_LENGTH))}`,
    ),
    check(
      "file_upload_size_check",
      sql`${t.sizeBytes} > 0 and ${t.partSize} > 0 and ${t.partCount} between 1 and ${sql.raw(String(FILE_UPLOAD_MAX_PARTS))}`,
    ),
    check(
      "file_upload_stored_check",
      sql`(${t.status} = 'stored') = (${t.sha256} is not null) and (${t.sha256} is null or ${t.sha256} ~ '^[0-9a-f]{64}$')`,
    ),
    check(
      "file_upload_load_check",
      sql`(${t.load} is null) = (${t.tableName} is null) and (${t.load} is null or ${t.status} = 'stored') and (${t.load} is null or coalesce(jsonb_typeof(${t.load}) = 'object' and jsonb_typeof(${t.load} -> 'schemaVersion') = 'number', false))`,
    ),
    check(
      "file_upload_lease_check",
      sql`${t.leaseCount} >= 0 and (${t.leaseCount} = 0) = (${t.leaseUntil} is null)`,
    ),
    check(
      "file_upload_claim_check",
      sql`(${t.claimId} is null) = (${t.claimUntil} is null) and (${t.claimId} is null or ${t.discardingAt} is not null)`,
    ),
    check(
      "file_upload_cleanup_check",
      sql`${t.cleanupAttempts} >= 0 and (${t.cleanupAttempts} = 0) = (${t.cleanupNextAt} is null)`,
    ),
  ],
);

/**
 * Trozo vigente de cada número de una subida (ADR 0052). Cada escritura de `putPart` va a una
 * clave nueva e inmutable (`uploads/<espacio>/<subida>/part-NNNNNN-<azar>.bin`), y esta tabla
 * dice qué objeto es el vigente para cada `part_index`. Al cerrarse la subida (`stored`) ninguna
 * fila cambia: los bytes de un archivo guardado son inmutables.
 */
export const fileUploadPart = pgTable(
  "file_upload_part",
  {
    workspaceId: workspaceId(),
    uploadId: uuid("upload_id").notNull(),
    partIndex: integer("part_index").notNull(),
    storageKey: text("storage_key").notNull().unique(),
    sizeBytes: integer("size_bytes").notNull(),
    createdAt: createdAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    primaryKey({ columns: [t.uploadId, t.partIndex] }),
    foreignKey({
      name: "file_upload_part_upload_fk",
      columns: [t.workspaceId, t.uploadId],
      foreignColumns: [fileUpload.workspaceId, fileUpload.id],
    }).onDelete("cascade"),
    check(
      "file_upload_part_index_check",
      sql`${t.partIndex} >= 0 and ${t.partIndex} < ${sql.raw(String(FILE_UPLOAD_MAX_PARTS))}`,
    ),
    check("file_upload_part_size_check", sql`${t.sizeBytes} > 0`),
    check("file_upload_part_key_check", sql`char_length(${t.storageKey}) between 1 and 512`),
  ],
);

/**
 * Cola acotada de objetos y carpetas por recolectar en el almacén de archivos (ADR 0052):
 * - `object`: clave de un trozo en escritura (anotada antes de `files.put`) o reemplazada al
 *   subir otra versión del mismo número; si el proceso muere, la limpieza lo borra al vencer
 *   `run_after` (solo si no quedó vigente en `file_upload_part`).
 * - `folder`: carpeta `uploads/<espacio>/<subida>/` de una subida cerrada o descartada; se
 *   vuelve a listar una vez pasado el plazo de gracia para recoger cualquier objeto no vigente
 *   (o todos si la subida se borró), sin listar nunca todo `uploads/`.
 * No referencia `file_upload`: sobrevive al borrado de la subida para limpiar restos tardíos.
 */
export const fileUploadGc = pgTable(
  "file_upload_gc",
  {
    id: id(),
    workspaceId: workspaceId(),
    uploadId: uuid("upload_id").notNull(),
    kind: text("kind", { enum: FILE_UPLOAD_GC_KINDS }).notNull(),
    target: text("target").notNull(),
    runAfter: timestamp("run_after", { withTimezone: true }).notNull(),
    claimId: uuid("claim_id"),
    claimUntil: timestamp("claim_until", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    createdAt: createdAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    uniqueIndex("file_upload_gc_kind_target_idx").on(t.kind, t.target),
    index("file_upload_gc_due_idx").on(t.runAfter, t.id),
    check("file_upload_gc_kind_check", sql`${t.kind} in ('object', 'folder')`),
    check("file_upload_gc_target_check", sql`char_length(${t.target}) between 1 and 512`),
    check("file_upload_gc_attempts_check", sql`${t.attempts} >= 0`),
    check("file_upload_gc_claim_check", sql`(${t.claimId} is null) = (${t.claimUntil} is null)`),
  ],
);

/**
 * La foto del catálogo de una conexión (tarea 7 de F1): una por conexión, que se reemplaza al
 * leer el catálogo de nuevo. `content` es el documento `catalog-snapshot` con su versión de
 * esquema. `resource_count` y `truncated` repiten lo que dice el documento, para listar sin
 * abrirlo. Se va con su conexión.
 *
 * `revision` es un valor al azar que cambia en cada escritura de la fila: es la versión con que
 * la app sabe si el índice que tiene en memoria sigue siendo el de la base (ADR 0078). No lo pone
 * la app: lo pone el disparador `catalog_snapshot_new_revision` de la migración
 * `catalog_snapshot_revision`, que este archivo no ve.
 */
export const catalogSnapshot = pgTable(
  "catalog_snapshot",
  {
    connectionId: uuid("connection_id").primaryKey(),
    workspaceId: workspaceId(),
    content: jsonb("content").notNull(),
    resourceCount: integer("resource_count").notNull(),
    truncated: boolean("truncated").notNull(),
    /** Con qué conector se leyó, para saber si lo que se ve puede venir de otro. */
    connectorId: text("connector_id").notNull(),
    readAt: timestamp("read_at", { withTimezone: true }).notNull().defaultNow(),
    readBy: uuid("read_by").references(() => user.id, { onDelete: "set null" }),
    revision: uuid("revision").notNull().defaultRandom(),
  },
  (t) => [
    foreignKey({
      name: "catalog_snapshot_connection_fk",
      columns: [t.workspaceId, t.connectionId],
      foreignColumns: [connection.workspaceId, connection.id],
    }).onDelete("cascade"),
    check("catalog_snapshot_count_check", sql`${t.resourceCount} >= 0`),
    check(
      "catalog_snapshot_content_check",
      sql`coalesce(jsonb_typeof(${t.content}) = 'object' and jsonb_typeof(${t.content} -> 'schemaVersion') = 'number', false)`,
    ),
  ],
);

export const QUERY_JOB_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
] as const;
export type QueryJobStatus = (typeof QUERY_JOB_STATUSES)[number];

/**
 * Una consulta larga que corre por la cola, en vez de dentro de la petición (tarea 11). La fila
 * es el estado compartido entre instancias: quién la tomó y hasta cuándo (`lease_until`), si
 * alguien pidió cancelarla, el comprobante de la fuente cuando esta sabe lanzar trabajos que se
 * recogen después (`ticket`) y dónde quedó el resultado.
 *
 * Su número es también el de su fila en `query_run`: una sola ejecución, un solo número.
 *
 * `request` lleva los valores de los parámetros, que no se guardan en claro: va sellada con la
 * caja de los secretos y se borra apenas la consulta termina. `request_version` dice con qué
 * forma se escribió; una instancia que no la conoce no la toma.
 */
export const queryJob = pgTable(
  "query_job",
  {
    id: id(),
    workspaceId: workspaceId(),
    /** Quien la pidió. Solo esa persona ve el estado y el resultado. */
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    origin: text("origin", { enum: QUERY_ORIGINS }).notNull(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => connection.id, { onDelete: "cascade" }),
    status: text("status", { enum: QUERY_JOB_STATUSES }).notNull().default("queued"),
    /** Lo que se ejecuta, sellado. Vacío cuando la consulta terminó. */
    request: text("request"),
    requestVersion: integer("request_version").notNull(),
    /** Antes de esto nadie la toma: la espera de un hueco en la conexión o entre revisiones. */
    runAfter: timestamp("run_after", { withTimezone: true }).notNull().defaultNow(),
    /** Quien la tomó la trabaja hasta aquí. Pasado este momento otra instancia puede tomarla. */
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    /** El hueco de la conexión que ocupa mientras corre. */
    slotId: uuid("slot_id"),
    /** El comprobante de la fuente, si lanzó el trabajo por su cuenta. */
    ticket: jsonb("ticket"),
    cancelRequestedAt: timestamp("cancel_requested_at", { withTimezone: true }),
    /** Cuándo se corta por tiempo. Se fija al empezar. */
    deadlineAt: timestamp("deadline_at", { withTimezone: true }),
    /** Dónde quedó el resultado en el almacén de archivos. */
    resultKey: text("result_key"),
    /**
     * Si es el refresco de lo vencido de una llave de la caché (tarea 31, ADR 0111): esa llave (el
     * resumen de la caché, que ya lleva el espacio). A lo más un refresco en cola o corriendo por
     * llave: lo garantiza el índice único de abajo, no un marcador aparte.
     */
    refreshKey: text("refresh_key"),
    /** Qué se le dice a quien pregunta cuando falló: código, mensaje y detalles públicos. */
    error: jsonb("error"),
    /** Hasta cuándo se guarda el resultado. */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    /**
     * La última vez que una llamada la tomó de la cola, haya encontrado lugar o no (tarea 24, ADR
     * 0114). `started_at` es la primera y no cambia: con ella sola, una consulta que vuelve a la cola
     * sin lugar conservaría para siempre el mismo puesto en el orden de los turnos.
     */
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // Para encontrar rápido lo que se puede tomar.
    index("query_job_claim_idx").on(t.runAfter).where(sql`${t.status} in ('queued', 'running')`),
    index("query_job_user_created_idx").on(t.workspaceId, t.userId, t.createdAt),
    // A quién hace más que no se le toma una consulta: la cola se toma por turnos entre personas.
    index("query_job_user_claimed_idx")
      .on(t.userId, t.claimedAt)
      .where(sql`${t.claimedAt} is not null`),
    // Cuántas consultas largas de primer plano tiene pendientes una persona (tarea 24, ADR 0114):
    // lo que pidió ella, no los refrescos de lo vencido ni el precalentado.
    index("query_job_person_pending_idx")
      .on(t.userId)
      .where(
        sql`${t.status} in ('queued', 'running') and ${t.refreshKey} is null and ${t.origin} <> 'prewarm'`,
      ),
    index("query_job_expires_idx").on(t.expiresAt).where(sql`${t.expiresAt} is not null`),
    // Un solo refresco pendiente por llave, en todas las instancias (ADR 0111). Un segundo que
    // choca con este índice se responde como "ya hay uno".
    uniqueIndex("query_job_refresh_pending_idx")
      .on(t.workspaceId, t.refreshKey)
      .where(sql`${t.refreshKey} is not null and ${t.status} in ('queued', 'running')`),
    // Para mirar cómo terminó el último refresco de una llave (el enfriamiento tras una falla).
    index("query_job_refresh_idx")
      .on(t.workspaceId, t.refreshKey, t.finishedAt)
      .where(sql`${t.refreshKey} is not null`),
    check("query_job_origin_check", sql`${t.origin} in ('editor', 'page', 'agent', 'prewarm')`),
    check(
      "query_job_status_check",
      sql`${t.status} in ('queued', 'running', 'succeeded', 'failed', 'cancelled')`,
    ),
    check("query_job_request_version_check", sql`${t.requestVersion} >= 1`),
    // Lo que terminó no guarda la consulta ni sus valores.
    check(
      "query_job_closed_check",
      sql`${t.status} in ('queued', 'running') or (${t.request} is null and ${t.finishedAt} is not null)`,
    ),
    check("query_job_result_check", sql`${t.resultKey} is null or ${t.status} = 'succeeded'`),
  ],
);

export const QUERY_SLOT_STATES = ["waiting", "running"] as const;
export type QuerySlotState = (typeof QUERY_SLOT_STATES)[number];

/**
 * El candado de una persona en el reparto de lugares (tarea 24, ADR 0114). El reparto cuenta lo que
 * una persona tiene corriendo en todas sus conexiones, y para que dos pasos no lo cuenten a la vez
 * toman primero esta fila (`for no key update`), antes de la de la conexión. Es una tabla propia y
 * no la fila de `user`: esa la escriben el perfil, la entrada por OIDC y las sesiones, y atar el
 * reparto a esas transacciones es el problema que otro cambio encontró con la fila de la conexión. La
 * fila se crea la primera vez que la persona pide un lugar y se va con ella.
 */
export const queryPersonLock = pgTable("query_person_lock", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  createdAt: createdAt(),
});

/**
 * Un lugar en la concurrencia de una conexión: ocupado (`running`) o en la cola corta
 * (`waiting`). Cada fila vence sola: así un proceso que se cayó no deja la conexión ocupada.
 * Se toma y se suelta en transacciones cortas, bajo el bloqueo de la persona y de la conexión:
 * sirve con varias instancias y con un intermediario de conexiones en modo transacción.
 *
 * Cada fila dice de quién es, si es de segundo plano (refrescos y precalentado) y con qué topes la
 * tomó su instancia: quien pide un lugar aplica el menor de los suyos y los de las filas vivas, así
 * dos instancias con otra configuración no pasan del tope más flojo ni del más estricto que haya
 * en uso (ADR 0114).
 */
export const querySlot = pgTable(
  "query_slot",
  {
    id: id(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => connection.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => queryPersonLock.userId, { onDelete: "cascade" }),
    /** De segundo plano: no cuenta para los topes de la persona, y tiene el suyo en la conexión. */
    background: boolean("background").notNull().default(false),
    /** El tope de la conexión con que la tomó su instancia (ya bajado por la conexión). */
    maxConcurrent: integer("max_concurrent").notNull(),
    /** El tope por persona con que la tomó su instancia. */
    maxPerPerson: integer("max_per_person").notNull(),
    state: text("state", { enum: QUERY_SLOT_STATES }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("query_slot_connection_idx").on(t.connectionId, t.state, t.id),
    index("query_slot_expires_idx").on(t.expiresAt),
    // Lo que una persona tiene corriendo en todas sus conexiones.
    index("query_slot_user_idx").on(t.userId, t.state),
    check("query_slot_state_check", sql`${t.state} in ('waiting', 'running')`),
    check("query_slot_limits_check", sql`${t.maxConcurrent} >= 1 and ${t.maxPerPerson} >= 1`),
  ],
);

/** Las dos familias de la cola de consultas largas: las que corren enteras y las que lanzan trabajos. */
export const QUERY_SIGNAL_FAMILIES = ["whole", "async"] as const;
export type QuerySignalFamily = (typeof QUERY_SIGNAL_FAMILIES)[number];

/**
 * La señal de la cola de consultas largas (ADR 0118, segunda ronda): una fila por familia con
 * las consultas que la próxima toma va a intentar, en orden. Retiene lugar a lo más una por familia
 * en toda la instalación: la primera de la lista que sigue pendiente y cuya conexión tiene lugar. Las
 * de delante no tenían lugar al escribirse; la última lo tenía, y solo cuenta si quien la escribió
 * tenía tomada su conexión (`last_granted`). Un refresco solo retiene si está en `granted`: su
 * conexión se vio llena mientras seguía en la lista.
 *
 * `version` cambia con cada lista distinta; `renewed_at` solo lo escribe quien va a correr (la llamada
 * de tareas o una corredora local): sin renovación por `SIGNAL_TTL_MS`, nada retiene. No guarda un
 * documento: `members` son números de `query_job`, sin llave foránea, porque una consulta cerrada o
 * borrada simplemente deja de contar.
 */
export const queryJobSignal = pgTable(
  "query_job_signal",
  {
    family: text("family", { enum: QUERY_SIGNAL_FAMILIES }).primaryKey(),
    members: uuid("members").array().notNull().default(sql`'{}'::uuid[]`),
    // Los refrescos de la lista que retienen si llegan a ser la activa: su conexión se vio llena
    // mientras seguían en la lista (ADR 0118, segunda ronda, D3).
    granted: uuid("granted").array().notNull().default(sql`'{}'::uuid[]`),
    lastGranted: boolean("last_granted").notNull().default(false),
    version: bigint("version", { mode: "number" }).notNull().default(0),
    writtenAt: timestamp("written_at", { withTimezone: true }).notNull().defaultNow(),
    renewedAt: timestamp("renewed_at", { withTimezone: true }),
  },
  (t) => [check("query_job_signal_family_check", sql`${t.family} in ('whole', 'async')`)],
);

/** Número de tablas que crea F0; una prueba lo compara con la base migrada. */
export const F0_TABLES = [
  "user",
  "session",
  "account",
  "verification",
  "auth_throttle",
  "workspace",
  "member",
  "group",
  "group_member",
  "invitation",
  "password_reset",
  "theme",
  "audit_log",
  "job",
  "job_run",
  "cache_entry",
  "app_setting",
] as const;

/** Tablas que suma F1. */
export const F1_TABLES = [
  "connection",
  "connection_secret",
  "dataset",
  "dataset_version",
  "dataset_draft",
  "query_run",
  "query_run_prune_day",
  "user_attribute",
  "user_attribute_value",
  "dataset_row_policy",
  "dataset_column_class",
  "materialization",
  "catalog_snapshot",
  "file_upload",
  "file_upload_part",
  "file_upload_gc",
  "query_job",
  "query_person_lock",
  "query_slot",
  "query_job_signal",
] as const;

/** Tablas que suma F2. */
export const F2_TABLES = ["page", "page_version", "comparison_rule", "user_page_state"] as const;

/** Tables added by F3. */
export const F3_TABLES = ["user_page_favorite"] as const;

/** Tablas que suma F2b. */
export const F2B_TABLES = [
  "agent_grant",
  "agent_settings",
  "agent_call",
  "agent_call_limited",
  "agent_call_window",
] as const;

/** Tablas que suma F4. */
export const F4_TABLES = ["dataset_saved", "dataset_copy"] as const;

/** Tablas que suma F5a. */
export const F5A_TABLES = [
  "data_model",
  "data_model_version",
  "data_model_draft",
  "data_model_verification",
  "analyst_settings",
  "analyst_turn",
] as const;
