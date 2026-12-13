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

export class ServiceTimingPpid1785000000002 implements MigrationInterface {
  name = "ServiceTimingPpid1785000000002";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0002-service-timing.sql"));
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      "UPDATE ppid.permohonan_informasi SET status = 'pending' WHERE status = 'in_progress'",
    );
    await queryRunner.query(
      "UPDATE ppid.keberatan_informasi SET status = 'pending' WHERE status = 'in_progress'",
    );
    await queryRunner.query(
      "ALTER TABLE ppid.permohonan_informasi " +
        "DROP CONSTRAINT ck_permohonan_timing, " +
        "DROP CONSTRAINT fk_permohonan_first_responded_by_user, " +
        "DROP COLUMN first_responded_at, " +
        "DROP COLUMN first_responded_by_user_id",
    );
    await queryRunner.query(
      "ALTER TABLE ppid.keberatan_informasi " +
        "DROP CONSTRAINT ck_keberatan_timing, " +
        "DROP CONSTRAINT fk_keberatan_first_responded_by_user, " +
        "DROP COLUMN first_responded_at, " +
        "DROP COLUMN first_responded_by_user_id",
    );
    await queryRunner.query(
      "ALTER TABLE ppid.permohonan_informasi DROP CONSTRAINT ck_permohonan_status",
    );
    await queryRunner.query(
      "ALTER TABLE ppid.permohonan_informasi ADD CONSTRAINT ck_permohonan_status " +
        "CHECK (status IN ('pending', 'approved', 'rejected'))",
    );
    await queryRunner.query(
      "ALTER TABLE ppid.keberatan_informasi DROP CONSTRAINT ck_keberatan_status",
    );
    await queryRunner.query(
      "ALTER TABLE ppid.keberatan_informasi ADD CONSTRAINT ck_keberatan_status " +
        "CHECK (status IN ('pending', 'responded'))",
    );
  }
}

export const migrations = [BaselinePpid1785000000001, ServiceTimingPpid1785000000002];
