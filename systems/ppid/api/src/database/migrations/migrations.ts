import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { MigrationInterface, QueryRunner } from "typeorm";

function readSql(name: string): string {
  return readFileSync(join(__dirname, "..", "sql", name), "utf8");
}

export class BaselinePpid1785000000001 implements MigrationInterface {
  name = "BaselinePpid1785000000001";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0001-baseline.sql"));
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query("DROP SCHEMA IF EXISTS ppid CASCADE");
  }
}

export const migrations = [BaselinePpid1785000000001];
