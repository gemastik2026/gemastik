import { DataSource, type DataSourceOptions } from "typeorm";
import {
  InformationRequestDocumentEntity,
  InformationRequestEntity,
} from "../information-requests/information-request.entity";
import { ObjectionDocumentEntity, ObjectionEntity } from "../objections/objection.entity";
import { UserEntity } from "../users/user.entity";
import { IntegrationIdempotencyEntity } from "../integration/idempotency.entity";
import { migrations } from "./migrations/migrations";

export const entities = [
  UserEntity,
  InformationRequestEntity,
  InformationRequestDocumentEntity,
  ObjectionEntity,
  ObjectionDocumentEntity,
  IntegrationIdempotencyEntity,
];

function envDatabaseUrl(): string {
  if (process.env["DATABASE_URL"]) return process.env["DATABASE_URL"];
  const usePpid = Boolean(process.env["PPID_POSTGRES_HOST"]);
  const host = usePpid ? process.env["PPID_POSTGRES_HOST"] : process.env["POSTGRES_HOST"];
  const database = usePpid ? process.env["PPID_POSTGRES_DB"] : process.env["POSTGRES_DB"];
  const user = usePpid ? process.env["PPID_POSTGRES_USER"] : process.env["POSTGRES_USER"];
  const password = usePpid
    ? process.env["PPID_POSTGRES_PASSWORD"]
    : process.env["POSTGRES_PASSWORD"];
  const port = usePpid ? process.env["PPID_POSTGRES_PORT"] : process.env["POSTGRES_PORT"];
  if (!host || !database || !user || !password) {
    throw new Error(
      "Set DATABASE_URL or all of PPID_POSTGRES_HOST, PPID_POSTGRES_DB, PPID_POSTGRES_USER and PPID_POSTGRES_PASSWORD",
    );
  }
  const url = new URL("postgresql://localhost");
  url.username = encodeURIComponent(user);
  url.password = encodeURIComponent(password);
  url.hostname = host;
  url.port = port ?? "5432";
  url.pathname = `/${database}`;
  return url.toString();
}

function databaseSsl(): false | { rejectUnauthorized: false } {
  const value = process.env["DATABASE_SSL"];
  return value === "true" || value === "1" ? { rejectUnauthorized: false } : false;
}

export function dataSourceOptions(overrides: Partial<DataSourceOptions> = {}): DataSourceOptions {
  const base: DataSourceOptions = {
    type: "postgres",
    url: envDatabaseUrl(),
    ssl: databaseSsl(),
    schema: "public",
    extra: { max: Number(process.env["DATABASE_POOL_MAX"] ?? 5) },
    entities,
    migrations,
    migrationsTableName: "ppid_migrations",
    migrationsRun: false,
    synchronize: false,
    logging: false,
  };
  return { ...base, ...overrides } as DataSourceOptions;
}

export function createDataSource(overrides: Partial<DataSourceOptions> = {}): DataSource {
  return new DataSource(dataSourceOptions(overrides));
}
