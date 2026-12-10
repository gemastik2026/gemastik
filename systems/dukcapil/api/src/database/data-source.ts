import { DataSource, type DataSourceOptions } from "typeorm";
import { validateConfig, sqlitePath } from "../config/configuration";
import { AdminUser, Application, ApplicationEvent } from "./entities";
import { migrations } from "./migrations/migrations";

export const entities = [Application, ApplicationEvent, AdminUser];

export function dataSourceOptions(overrides: Partial<DataSourceOptions> = {}): DataSourceOptions {
  const config = validateConfig(process.env);
  const base: DataSourceOptions = {
    type: "better-sqlite3",
    database: sqlitePath(config.DUKCAPIL_DATABASE_URL),
    entities,
    migrations,
    migrationsTableName: "dukcapil_migrations",
    migrationsRun: false,
    synchronize: false,
    logging: false,
    prepareDatabase: (database: { pragma: (value: string) => unknown }) => {
      database.pragma("journal_mode = WAL");
      database.pragma("foreign_keys = ON");
    },
  };
  return { ...base, ...overrides } as DataSourceOptions;
}

export function createDataSource(overrides: Partial<DataSourceOptions> = {}): DataSource {
  return new DataSource(dataSourceOptions(overrides));
}
