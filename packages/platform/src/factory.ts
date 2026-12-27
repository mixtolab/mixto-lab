/**
 * Arma los adaptadores que eligió la instalación en su configuración. Es el único lugar que
 * decide entre implementaciones; el resto de la app recibe el contrato.
 */
import { type AppConfig, AppError } from "@mixto/core";
import type { Database, DatabaseExecutor } from "@mixto/db";
import { createMemoryCache } from "./cache/memory";
import { createPostgresCache } from "./cache/postgres";
import { createRedisCache } from "./cache/redis";
import type { Cache } from "./cache/types";
import { createDiskFileStore } from "./files/disk";
import { createS3FileStore } from "./files/s3";
import type { FileStore } from "./files/types";
import { createSmtpMailer } from "./mail/smtp";
import type { Mailer } from "./mail/types";
import {
  createPostgresMaterializationStore,
  materializationRoleSecret,
} from "./materialization/postgres";
import type { MaterializationStore } from "./materialization/types";

type CacheConfig = Pick<
  AppConfig,
  | "CACHE_DRIVER"
  | "REDIS_URL"
  | "REDIS_CONNECT_TIMEOUT_SECONDS"
  | "REDIS_COMMAND_TIMEOUT_SECONDS"
  | "REDIS_KEEPALIVE_SECONDS"
>;

export function createCacheFromConfig(config: CacheConfig, db: DatabaseExecutor): Cache {
  switch (config.CACHE_DRIVER) {
    case "memory":
      return createMemoryCache();
    case "postgres":
      return createPostgresCache(db);
    case "redis": {
      // La configuración ya lo exige al arrancar; esto cubre a quien la arme a mano. Armar la caché
      // no conecta: el primer uso lo hace, con los plazos de la configuración (ADR 0097).
      if (!config.REDIS_URL) {
        throw new AppError("config_invalid", "REDIS_URL is required when CACHE_DRIVER=redis");
      }
      return createRedisCache({
        url: config.REDIS_URL,
        connectTimeoutMs: config.REDIS_CONNECT_TIMEOUT_SECONDS * 1000,
        commandTimeoutMs: config.REDIS_COMMAND_TIMEOUT_SECONDS * 1000,
        keepAliveMs: config.REDIS_KEEPALIVE_SECONDS * 1000,
      });
    }
  }
}

type FilesConfig = Pick<
  AppConfig,
  | "FILES_DRIVER"
  | "FILES_DIR"
  | "S3_ENDPOINT"
  | "S3_REGION"
  | "S3_BUCKET"
  | "S3_ACCESS_KEY_ID"
  | "S3_SECRET_ACCESS_KEY"
  | "S3_URL_STYLE"
>;

export function createFileStoreFromConfig(config: FilesConfig): FileStore {
  if (config.FILES_DRIVER === "disk") {
    if (!config.FILES_DIR) {
      throw new AppError("config_invalid", "FILES_DIR is required when FILES_DRIVER=disk");
    }
    return createDiskFileStore(config.FILES_DIR);
  }
  const { S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY } = config;
  if (!S3_ENDPOINT || !S3_REGION || !S3_BUCKET || !S3_ACCESS_KEY_ID || !S3_SECRET_ACCESS_KEY) {
    throw new AppError("config_invalid", "S3 settings are incomplete for FILES_DRIVER=s3");
  }
  return createS3FileStore({
    endpoint: S3_ENDPOINT,
    region: S3_REGION,
    bucket: S3_BUCKET,
    accessKeyId: S3_ACCESS_KEY_ID,
    secretAccessKey: S3_SECRET_ACCESS_KEY,
    urlStyle: config.S3_URL_STYLE,
  });
}

type MailConfig = Pick<
  AppConfig,
  "SMTP_HOST" | "SMTP_PORT" | "SMTP_SECURITY" | "SMTP_USER" | "SMTP_PASSWORD" | "MAIL_FROM"
>;

/** El envío de correo de la instalación, o nulo si no configuró un servidor de correo. */
export function createMailerFromConfig(config: MailConfig): Mailer | null {
  if (!config.SMTP_HOST) return null;
  if (!config.MAIL_FROM) {
    throw new AppError("config_invalid", "MAIL_FROM is required when SMTP_HOST is set");
  }
  return createSmtpMailer({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    security: config.SMTP_SECURITY,
    from: config.MAIL_FROM,
    ...(config.SMTP_USER && config.SMTP_PASSWORD
      ? { auth: { user: config.SMTP_USER, password: config.SMTP_PASSWORD } }
      : {}),
  });
}

type MaterializationConfig = Pick<AppConfig, "DATABASE_URL" | "DATABASE_POOL_MAX" | "AUTH_SECRET">;

/** Los topes de conexiones de lectura del almacén (ADR 0114). Sin ellos, los de siempre. */
export interface MaterializationPoolLimits {
  /** Entre todos los espacios de la instancia. Sin valor, `DATABASE_POOL_MAX`. */
  readonly poolMax?: number;
  /** Los que puede tener un solo espacio. Sin valor, la mitad del total hacia arriba. */
  readonly poolMaxPerSpace?: number;
}

/**
 * El almacén de materialización de la instalación (ADR 0033). Hoy hay una implementación: en la
 * misma base de la app, con un esquema y un rol de lectura aislado por conexión de archivos
 * (ADR 0064). La clave de cada rol se deriva
 * de `AUTH_SECRET`: no hay variables nuevas.
 */
export function createMaterializationStoreFromConfig(
  config: MaterializationConfig,
  db: Database,
  limits: MaterializationPoolLimits = {},
): MaterializationStore {
  return createPostgresMaterializationStore({
    pool: db.$client,
    databaseUrl: config.DATABASE_URL,
    roleSecret: materializationRoleSecret(config.AUTH_SECRET),
    readerPoolMax: limits.poolMax ?? config.DATABASE_POOL_MAX,
    ...(limits.poolMaxPerSpace === undefined
      ? {}
      : { readerPoolMaxPerSpace: limits.poolMaxPerSpace }),
  });
}
