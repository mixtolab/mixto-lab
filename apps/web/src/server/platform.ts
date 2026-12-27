/**
 * Adaptadores de la instalación (caché, archivos y almacén de materialización), uno por proceso,
 * armados desde la configuración. El resto de la app recibe el contrato y no sabe qué
 * implementación hay detrás.
 */
import { concurrencyLimitsOf } from "@mixto/core";
import {
  type Cache,
  createCacheFromConfig,
  createFileStoreFromConfig,
  createMaterializationStoreFromConfig,
  type FileStore,
  type MaterializationStore,
} from "@mixto/platform";
import { getConfig } from "./config";
import { getDb } from "./db";

const holder = globalThis as typeof globalThis & {
  __mixtoCache?: Cache;
  __mixtoFiles?: FileStore;
  __mixtoMaterialization?: MaterializationStore;
};

export function getCache(): Cache {
  holder.__mixtoCache ??= createCacheFromConfig(getConfig(), getDb());
  return holder.__mixtoCache;
}

export function getFileStore(): FileStore {
  holder.__mixtoFiles ??= createFileStoreFromConfig(getConfig());
  return holder.__mixtoFiles;
}

/**
 * El almacén de materialización (ADR 0033). Armarlo no toca la base: el lugar de cada espacio se
 * prepara la primera vez que se usa.
 */
export function getMaterializationStore(): MaterializationStore {
  const config = getConfig();
  const limits = concurrencyLimitsOf(config);
  holder.__mixtoMaterialization ??= createMaterializationStoreFromConfig(config, getDb(), {
    poolMax: limits.materializationPoolMax,
    poolMaxPerSpace: limits.materializationPoolMaxPerSpace,
  });
  return holder.__mixtoMaterialization;
}
