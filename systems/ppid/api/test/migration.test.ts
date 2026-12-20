import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createDataSource } from "../src/database/data-source";
import type { DataSource } from "typeorm";

const SQL_DIR = join(__dirname, "..", "src", "database", "sql");

function sqlWithSchema(name: string, schema: string): string {
  return readFileSync(join(SQL_DIR, name), "utf8").replaceAll(/\bppid\b/g, schema);
}

describe("service timing migration", () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = createDataSource();
    await dataSource.initialize();
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  it("upgrades a baseline database that already contains legacy tickets", async () => {
    const schema = "migration_check";
    const runner = dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();

    try {
      await runner.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await runner.query(sqlWithSchema("0001-baseline.sql", schema));

      await runner.query(
        `INSERT INTO ${schema}.users (username, hashed_password) VALUES ('legacy-admin', 'x')`,
      );
      await runner.query(
        `INSERT INTO ${schema}.permohonan_informasi (
           ticket_number, nama_lengkap, nik, alamat, pekerjaan, no_telpon, email,
           rincian_informasi, tujuan_penggunaan, cara_memperoleh,
           cara_mendapatkan_salinan, status, admin_response, rejection_reason,
           processed_at, processed_by_user_id, created_at, updated_at
         ) VALUES (
           '001/PPID/I/2026', 'Pemohon Lama', '1234567890123456', 'Alamat lama',
           'Pekerja', '081234567890', 'lama@example.com', 'Rincian lama', 'Tujuan lama',
           'salinan', 'email', 'approved', 'Jawaban lama', NULL,
           now() - interval '2 hours', 1, now() - interval '10 hours', now() - interval '2 hours'
         )`,
      );
      await runner.query(
        `INSERT INTO ${schema}.keberatan_informasi (
           ticket_number, permohonan_id, nomor_permohonan, nama_lengkap, alamat,
           no_telpon, email, jenis_keberatan, alasan_keberatan, kasus_posisi,
           pernyataan_disetujui, status, admin_response, processed_at,
           processed_by_user_id, created_at, updated_at
         ) VALUES (
           '001/KBR/I/2026', 1, '001/PPID/I/2026', 'Pemohon Lama', 'Alamat lama',
           '081234567890', 'lama@example.com', 'Tidak ditanggapinya permintaan informasi',
           'Alasan lama', 'Kasus lama', TRUE, 'pending', NULL, NULL, NULL,
           now() - interval '1 hour', now() - interval '1 hour'
         )`,
      );

      await runner.query(sqlWithSchema("0002-service-timing.sql", schema));

      const columns = z.array(z.object({ column_name: z.string() })).parse(
        await runner.query(
          `SELECT column_name FROM information_schema.columns
          WHERE table_schema = $1 AND table_name = 'permohonan_informasi'`,
          [schema],
        ),
      );
      const names = columns.map((column) => column.column_name);
      expect(names).toEqual(
        expect.arrayContaining(["first_responded_at", "first_responded_by_user_id"]),
      );

      const legacy = z
        .array(z.object({ first_responded_at: z.date().nullable() }))
        .parse(
          await runner.query(
            `SELECT first_responded_at FROM ${schema}.permohonan_informasi WHERE id = 1`,
          ),
        );
      expect(legacy[0]?.first_responded_at).toBeNull();

      await runner.query(
        `UPDATE ${schema}.keberatan_informasi
            SET status = 'in_progress',
                first_responded_at = created_at + interval '1 hour',
                first_responded_by_user_id = 1
          WHERE id = 1`,
      );
      const objection = z
        .array(z.object({ status: z.string(), first_responded_by_user_id: z.number() }))
        .parse(
          await runner.query(
            `SELECT status, first_responded_by_user_id
           FROM ${schema}.keberatan_informasi WHERE id = 1`,
          ),
        );
      expect(objection[0]).toMatchObject({
        status: "in_progress",
        first_responded_by_user_id: 1,
      });

      await runner.query("SAVEPOINT invalid_timing");
      await expect(
        runner.query(
          `UPDATE ${schema}.permohonan_informasi
              SET first_responded_at = created_at + interval '3 hours',
                  processed_at = created_at + interval '1 hour'
            WHERE id = 1`,
        ),
      ).rejects.toThrow();
      await runner.query("ROLLBACK TO SAVEPOINT invalid_timing");
    } finally {
      await runner.rollbackTransaction();
      await runner.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await runner.release();
    }
  });
});
