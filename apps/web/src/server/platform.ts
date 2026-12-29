/**
 * Installation adapters (cache, files and materialization store), one per process, built from the
 * configuration. The rest of the app receives the contract and does not know what implementation is
 * behind.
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
 * The materialization store (ADR 0033). Building it does not touch the database: the slot of each
 * workspace is prepared the first time it is used.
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
