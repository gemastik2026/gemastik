import { DataSource, type DataSourceOptions } from "typeorm";
import { AdminUserEntity } from "../applications/admin-user.entity";
import { ApplicationEventEntity } from "../applications/application-event.entity";
import { ApplicationEntity } from "../applications/application.entity";
import { loadConfig } from "../config/configuration";
import {
  DropDpmptspVerificationCode1700000000003,
  InitialDpmptspSchema1700000000001,
  LegacyDpmptspCompatibility1700000000002,
} from "./migrations/migrations";

export const migrations = [
  InitialDpmptspSchema1700000000001,
  LegacyDpmptspCompatibility1700000000002,
  DropDpmptspVerificationCode1700000000003,
];

export function dataSourceOptions(overrides: Partial<DataSourceOptions> = {}): DataSourceOptions {
  const database = process.env["DATABASE_URL"]
    ? loadConfig(process.env).databaseUrl
    : "./dpmptsp.db";
  const base: DataSourceOptions = {
    type: "better-sqlite3",
    database,
    entities: [ApplicationEntity, ApplicationEventEntity, AdminUserEntity],
    migrations,
    migrationsTableName: "dpmptsp_migrations",
    migrationsRun: false,
    migrationsTransactionMode: "each",
    synchronize: false,
    logging: process.env["DPMPTSP_DATABASE_LOG"] === "true",
  };
  return { ...base, ...overrides } as DataSourceOptions;
}

export function createDataSource(overrides: Partial<DataSourceOptions> = {}): DataSource {
  return new DataSource(dataSourceOptions(overrides));
}
