import { DataSource, type DataSourceOptions } from "typeorm";
import { migrations } from "./migrations/migrations";

export function dataSourceOptions(overrides: Partial<DataSourceOptions> = {}): DataSourceOptions {
  const url = process.env["DATABASE_URL"] ?? "postgres://govagent:govagent@localhost:5432/govagent";
  const ssl =
    process.env["DATABASE_SSL"] === "true" || process.env["DATABASE_SSL"] === "1"
      ? { rejectUnauthorized: false }
      : false;

  const base: DataSourceOptions = {
    type: "postgres",
    url,
    ssl,
    extra: {
      max: Number(process.env["DATABASE_POOL_MAX"] ?? 10),
    },
    entities: [],
    migrations,
    migrationsTableName: "platform_migrations",
    migrationsRun: false,
    synchronize: false,
    logging: process.env["DATABASE_LOG"] === "true",
  };
  return { ...base, ...overrides } as DataSourceOptions;
}

export function createDataSource(overrides: Partial<DataSourceOptions> = {}): DataSource {
  return new DataSource(dataSourceOptions(overrides));
}
