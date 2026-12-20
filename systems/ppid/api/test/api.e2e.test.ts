import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { DataSource } from "typeorm";
import { strToU8, zipSync } from "fflate";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/app.setup";
import { AuthService } from "../src/auth/auth.service";
import { ensureFirstAdmin } from "../src/bootstrap/bootstrap-admin";

const ORIGIN = "http://testserver";
const ADMIN_USERNAME = "admin-test";
const ADMIN_PASSWORD = "password-test-123";
const INTEGRATION_TOKEN = "integration-test-token-with-at-least-32-chars";
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n");

const DRAFT = {
  nama_lengkap: "Pemohon Uji",
  nik: "1234567890123456",
  alamat: "Jalan Pengujian Nomor 1",
  pekerjaan: "Peneliti",
  no_telpon: "081234567890",
  email: "pemohon@example.com",
  rincian_informasi: "Rincian informasi publik yang dibutuhkan",
  tujuan_penggunaan: "Untuk informasi pribadi keluarga",
  cara_memperoleh: "salinan",
  cara_mendapatkan_salinan: "email",
};

const OBJECTION_DRAFT = {
  nama_lengkap: DRAFT.nama_lengkap,
  alamat: DRAFT.alamat,
  no_telpon: DRAFT.no_telpon,
  email: DRAFT.email,
  nomor_permohonan: "",
  jenis_keberatan: "Tidak ditanggapinya permintaan informasi",
  alasan_keberatan: "Permohonan belum memperoleh tanggapan yang diperlukan.",
  kasus_posisi: "Permohonan telah diajukan dan batas waktu layanan telah berlalu.",
  pernyataan_disetujui: "true",
};

function docx(): Buffer {
  return Buffer.from(
    zipSync({
      "[Content_Types].xml": strToU8("<Types />"),
      "word/document.xml": strToU8("<document />"),
    }),
  );
}

function xlsx(): Buffer {
  return Buffer.from(
    zipSync({
      "[Content_Types].xml": strToU8("<Types />"),
      "xl/workbook.xml": strToU8("<workbook />"),
    }),
  );
}

describe("PPID API with real PostgreSQL", () => {
  let app: INestApplication;
  let server: ReturnType<INestApplication["getHttpServer"]>;
  let dataSource: DataSource;

  const login = async (username: string = ADMIN_USERNAME, password: string = ADMIN_PASSWORD) => {
    const agent = request.agent(server);
    const post = agent.post.bind(agent);
    agent.post = (url: string) => post(url).set("Origin", ORIGIN);
    await agent.post("/api/auth/login").send({ username, password }).expect(200);
    return agent;
  };

  const submit = (
    overrides: Record<string, unknown> = {},
    options: {
      ktp?: [string, Buffer, string] | null | undefined;
      tor?: [string, Buffer, string] | undefined;
    } = {},
  ) => {
    const payload = { ...DRAFT, ...overrides };
    let builder = request(server).post("/api/public/permohonan").set("Origin", ORIGIN);
    for (const [key, value] of Object.entries(payload)) {
      if (value !== undefined) builder = builder.field(key, value);
    }
    if (options.ktp !== null) {
      const [filename, buffer, type] = options.ktp ?? ["ktp.pdf", PDF, "application/pdf"];
      builder = builder.attach("ktp", buffer, { filename, contentType: type });
    }
    if (options.tor) {
      builder = builder.attach("tor", options.tor[1], {
        filename: options.tor[0],
        contentType: options.tor[2],
      });
    }
    return builder;
  };

  const submitObjection = (
    original: request.Response,
    overrides: Record<string, unknown> = {},
    files: {
      pendukung?: [string, Buffer, string] | undefined;
      ktp?: [string, Buffer, string] | undefined;
    } = {},
  ) => {
    const payload = {
      ...OBJECTION_DRAFT,
      nomor_permohonan: original.body.ticket_number as string,
      ...overrides,
    };
    let builder = request(server).post("/api/public/keberatan").set("Origin", ORIGIN);
    for (const [key, value] of Object.entries(payload)) {
      builder = builder.field(key, value);
    }
    if (files.pendukung) {
      builder = builder.attach("file_pendukung", files.pendukung[1], {
        filename: files.pendukung[0],
        contentType: files.pendukung[2],
      });
    }
    if (files.ktp) {
      builder = builder.attach("file_ktp", files.ktp[1], {
        filename: files.ktp[0],
        contentType: files.ktp[2],
      });
    }
    return builder;
  };

  const integration = (path: string) =>
    request(server)
      .post(`/integration/v1${path}`)
      .set("Authorization", `Bearer ${INTEGRATION_TOKEN}`);

  const createIntegrationRequest = (key: string, draft: Record<string, unknown> = DRAFT) =>
    integration("/information-requests").set("Idempotency-Key", key).send(draft);

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication({ bodyParser: false });
    await configureApp(app);
    await app.init();
    server = app.getHttpServer();
    dataSource = app.get(DataSource);
  });

  beforeEach(async () => {
    await dataSource.query(
      "TRUNCATE TABLE ppid.berkas_dokumen, ppid.berkas_keberatan, " +
        "ppid.integration_idempotency, ppid.keberatan_informasi, ppid.permohonan_informasi " +
        "RESTART IDENTITY CASCADE",
    );
  });

  afterAll(async () => {
    await app.close();
  });

  it("keeps migrations and administrator bootstrap idempotent", async () => {
    const created = await submit().expect(201);
    const usersBefore = await dataSource.query<Array<{ count: string }>>(
      "SELECT COUNT(*)::text AS count FROM ppid.users",
    );
    const applied = await dataSource.runMigrations({ transaction: "each" });
    expect(applied).toHaveLength(0);
    const bootstrap = await ensureFirstAdmin(dataSource, {
      username: "another-admin",
      password: "another-password",
      environment: "test",
    });
    expect(bootstrap).toBe("preserved");
    const usersAfter = await dataSource.query<Array<{ count: string }>>(
      "SELECT COUNT(*)::text AS count FROM ppid.users",
    );
    expect(requiredValue(usersAfter[0]).count).toBe(requiredValue(usersBefore[0]).count);
    const requests = await dataSource.query<Array<{ count: string }>>(
      "SELECT COUNT(*)::text AS count FROM ppid.permohonan_informasi",
    );
    expect(requiredValue(requests[0]).count).toBe("1");
    const detail = await (await login()).get(`/api/admin/permohonan/${String(created.body.id)}`);
    expect(detail.status).toBe(200);
  });

  it("authenticates with an HttpOnly cookie, enforces origins, and logs out", async () => {
    await request(server).get("/api/admin/dashboard/summary").expect(401);
    await request(server)
      .post("/api/auth/login")
      .set("Origin", ORIGIN)
      .send({ username: ADMIN_USERNAME, password: "salah" })
      .expect(401);

    const agent = request.agent(server);
    const loginResponse = await agent
      .post("/api/auth/login")
      .set("Origin", ORIGIN)
      .send({ username: ADMIN_USERNAME, password: ADMIN_PASSWORD })
      .expect(200);
    expect(loginResponse.body).toMatchObject({
      message: "Login berhasil",
      user: { username: ADMIN_USERNAME },
    });
    const cookie = loginResponse.headers["set-cookie"]?.[0] ?? "";
    expect(cookie).toContain("HttpOnly");
    expect(cookie.toLowerCase()).toContain("samesite=strict");
    expect(cookie).toContain("access_token=");

    const me = await agent.get("/api/auth/me").expect(200);
    expect(me.body.username).toBe(ADMIN_USERNAME);

    await agent.post("/api/auth/logout").set("Origin", ORIGIN).expect(200);
    await agent.get("/api/auth/me").expect(401);
  });

  it("blocks cross-origin admin mutations", async () => {
    const submitted = await submit().expect(201);
    const agent = await login();
    await agent
      .post(`/api/admin/permohonan/${String(submitted.body.id)}/reject`)
      .set("Origin", "https://evil.example.test")
      .send({ rejection_reason: "Tidak boleh dari origin asing." })
      .expect(403);
    const rawAgent = request.agent(server);
    await rawAgent
      .post("/api/auth/login")
      .set("Origin", ORIGIN)
      .send({ username: ADMIN_USERNAME, password: ADMIN_PASSWORD })
      .expect(200);
    await rawAgent
      .post(`/api/admin/permohonan/${String(submitted.body.id)}/reject`)
      .send({ rejection_reason: "Tidak boleh tanpa origin." })
      .expect(403);
  });

  it("submits, tracks, validates uploads, and keeps private files private", async () => {
    const first = await submit().expect(201);
    const second = await submit({ nik: "9999999999999999", email: "kedua@example.com" }).expect(
      201,
    );
    expect(first.body.ticket_number).toMatch(/^\d{3}\/PPID\/[IVXLCDM]+\/\d{4}$/);
    expect(first.body.ticket_number).not.toBe(second.body.ticket_number);
    expect(first.body.status).toBe("pending");

    const lookup = {
      ticket_number: first.body.ticket_number as string,
      nik: DRAFT.nik,
    };
    const status = await request(server)
      .post("/api/public/permohonan/status")
      .send(lookup)
      .expect(200);
    expect(Object.keys(status.body).sort()).toEqual(
      [
        "admin_response",
        "created_at",
        "first_responded_at",
        "processed_at",
        "rejection_reason",
        "result_file",
        "rincian_informasi",
        "status",
        "ticket_number",
      ].sort(),
    );
    expect(status.body.status).toBe("pending");
    expect(status.body.result_file).toBeNull();

    await request(server)
      .post("/api/public/permohonan/status")
      .send({ ...lookup, nik: "0000000000000000" })
      .expect(404, { detail: "Permohonan tidak ditemukan" });

    const agent = await login();
    const detail = await agent.get(`/api/admin/permohonan/${String(first.body.id)}`).expect(200);
    const ktp = (detail.body.berkas as Array<{ id: number; jenis_berkas: string }>).find(
      (file) => file.jenis_berkas === "ktp",
    );
    expect(ktp).toBeDefined();
    await request(server)
      .post(`/api/public/permohonan/hasil/${String(ktp?.id)}/download`)
      .send(lookup)
      .expect(404);
  });

  it("rejects invalid text, files, MIME types, sizes, and conditional ToR", async () => {
    await submit({ nik: "123" }).expect(422);
    await submit({ nama_lengkap: "A" }).expect(422);
    await submit({ alamat: "X" }).expect(422);
    await submit({ no_telpon: "+628123456789" }).expect(422);
    await submit({ rincian_informasi: "pendek" }).expect(422);
    await submit({ cara_memperoleh: "sembarang" }).expect(422);
    await submit({ email: "bukan-email" }).expect(422);
    await submit(
      {},
      { ktp: ["ktp.pdf", Buffer.from("<html>bukan PDF</html>"), "application/pdf"] },
    ).expect(422);
    await submit({}, { ktp: ["ktp.pdf", PDF, "image/jpeg"] }).expect(422);
    await submit(
      {},
      {
        ktp: [
          "ktp.pdf",
          Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(5 * 1024 * 1024)]),
          "application/pdf",
        ],
      },
    ).expect(413);
    await submit({ tujuan_penggunaan: "Untuk penelitian tugas akhir" }).expect(422);
    await submit({}, { ktp: null }).expect(422);

    const accepted = await submit(
      { tujuan_penggunaan: "Untuk penelitian tugas akhir" },
      {
        ktp: ["../../identitas.pdf", PDF, "application/pdf"],
        tor: [
          "kerangka.docx",
          docx(),
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ],
      },
    ).expect(201);
    const agent = await login();
    const detail = await agent.get(`/api/admin/permohonan/${String(accepted.body.id)}`).expect(200);
    const names = Object.fromEntries(
      (detail.body.berkas as Array<{ jenis_berkas: string; nama_file_asli: string }>).map(
        (file) => [file.jenis_berkas, file.nama_file_asli],
      ),
    );
    expect(names).toEqual({ ktp: "identitas.pdf", tor: "kerangka.docx" });
  });

  it("approves with a result file and lets the applicant download it", async () => {
    const submitted = await submit().expect(201);
    const agent = await login();
    await agent.post(`/api/admin/permohonan/${String(submitted.body.id)}/approve`).expect(409);
    await agent.post(`/api/admin/permohonan/${String(submitted.body.id)}/start`).expect(200);
    await agent.post(`/api/admin/permohonan/${String(submitted.body.id)}/approve`).expect(422);

    const result = xlsx();
    const approved = await agent
      .post(`/api/admin/permohonan/${String(submitted.body.id)}/approve`)
      .attach("result", result, {
        filename: "hasil.xlsx",
        contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      })
      .expect(200);
    expect(approved.body.status).toBe("approved");
    const file = (approved.body.berkas as Array<{ id: number; jenis_berkas: string }>).find(
      (item) => item.jenis_berkas === "result",
    );
    expect(file).toBeDefined();

    const lookup = { ticket_number: submitted.body.ticket_number as string, nik: DRAFT.nik };
    const status = await request(server)
      .post("/api/public/permohonan/status")
      .send(lookup)
      .expect(200);
    expect(status.body.result_file.id).toBe(file?.id);

    const download = await request(server)
      .post(`/api/public/permohonan/hasil/${String(file?.id)}/download`)
      .send(lookup)
      .buffer(true)
      .parse((response, callback) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => {
          chunks.push(chunk);
        });
        response.on("end", () => {
          callback(null, Buffer.concat(chunks));
        });
      })
      .expect(200);
    expect(download.headers["cache-control"]).toBe("no-store");
    expect(Buffer.compare(download.body as Buffer, result)).toBe(0);

    const fake = await submit({ nik: "1111111111111111" }).expect(201);
    await agent.post(`/api/admin/permohonan/${String(fake.body.id)}/start`).expect(200);
    await agent
      .post(`/api/admin/permohonan/${String(fake.body.id)}/approve`)
      .attach("result", Buffer.from("bukan pdf"), {
        filename: "hasil.pdf",
        contentType: "application/pdf",
      })
      .expect(422);
    const untouched = await agent.get(`/api/admin/permohonan/${String(fake.body.id)}`).expect(200);
    expect(untouched.body.status).toBe("in_progress");

    const textOnly = await submit({ nik: "2222222222222222" }).expect(201);
    await agent.post(`/api/admin/permohonan/${String(textOnly.body.id)}/start`).expect(200);
    const textApproved = await agent
      .post(`/api/admin/permohonan/${String(textOnly.body.id)}/approve`)
      .field("admin_response", "Informasi tersedia pada portal resmi.")
      .expect(200);
    expect(textApproved.body.admin_response).toContain("Informasi tersedia");
  });

  it("rejects requests and makes the decision terminal", async () => {
    const submitted = await submit().expect(201);
    const agent = await login();
    await agent
      .post(`/api/admin/permohonan/${String(submitted.body.id)}/reject`)
      .send({ rejection_reason: "Belum boleh diputuskan." })
      .expect(409);
    await agent.post(`/api/admin/permohonan/${String(submitted.body.id)}/start`).expect(200);
    await agent
      .post(`/api/admin/permohonan/${String(submitted.body.id)}/reject`)
      .send({ rejection_reason: "   " })
      .expect(422);
    const rejected = await agent
      .post(`/api/admin/permohonan/${String(submitted.body.id)}/reject`)
      .send({ rejection_reason: "Informasi dikecualikan berdasarkan ketentuan." })
      .expect(200);
    expect(rejected.body.status).toBe("rejected");

    await agent
      .post(`/api/admin/permohonan/${String(submitted.body.id)}/approve`)
      .field("admin_response", "Tidak boleh berubah lagi")
      .expect(409);

    const status = await request(server)
      .post("/api/public/permohonan/status")
      .send({ ticket_number: submitted.body.ticket_number as string, nik: DRAFT.nik })
      .expect(200);
    expect(status.body.rejection_reason).toContain("Informasi dikecualikan");
  });

  it("accepts objections once and supports admin response and both private slots", async () => {
    const original = await submit().expect(201);
    const submitted = await submitObjection(
      original,
      {},
      {
        pendukung: ["../../pendukung.pdf", PDF, "application/pdf"],
        ktp: ["identitas.pdf", PDF, "application/pdf"],
      },
    ).expect(201);
    expect(submitted.body.ticket_number).toMatch(/^\d{3}\/KBR\/[IVXLCDM]+\/\d{4}$/);
    expect(submitted.body.status).toBe("pending");

    await submitObjection(original).expect(409, {
      detail: "Keberatan untuk permohonan ini sudah terdaftar",
    });
    const other = await submit().expect(201);
    await submitObjection(other, { nama_lengkap: "Orang Lain" }).expect(404);
    await submitObjection(other, { email: "orang-lain@example.com" }).expect(404);

    const agent = await login();
    const detail = await agent.get(`/api/admin/keberatan/${String(submitted.body.id)}`).expect(200);
    expect(detail.body.berkas.jenis_berkas).toBe("dokumen_pendukung");
    expect(
      detail.body.berkas_items.map((item: { jenis_berkas: string }) => item.jenis_berkas),
    ).toEqual(["ktp", "dokumen_pendukung"]);
    for (const jenis of ["ktp", "dokumen_pendukung"]) {
      const download = await agent
        .get(`/api/admin/keberatan/${String(submitted.body.id)}/berkas/download`)
        .query({ jenis_berkas: jenis })
        .expect(200);
      expect(download.headers["cache-control"]).toBe("no-store");
    }

    await agent
      .post(`/api/admin/keberatan/${String(submitted.body.id)}/respond`)
      .send({ admin_response: "Belum boleh ditanggapi." })
      .expect(409);
    await agent.post(`/api/admin/keberatan/${String(submitted.body.id)}/start`).expect(200);
    await agent
      .post(`/api/admin/keberatan/${String(submitted.body.id)}/respond`)
      .send({ admin_response: "   " })
      .expect(422);
    const responded = await agent
      .post(`/api/admin/keberatan/${String(submitted.body.id)}/respond`)
      .send({ admin_response: "Keberatan telah ditelaah oleh Atasan PPID." })
      .expect(200);
    expect(responded.body.status).toBe("responded");
    await agent
      .post(`/api/admin/keberatan/${String(submitted.body.id)}/respond`)
      .send({ admin_response: "Tidak boleh dua kali." })
      .expect(409);
  });

  it("projects only safe completed requests into the public archive", async () => {
    const first = await submit().expect(201);
    const second = await submit({ nik: "9999999999999999", email: "kedua@example.com" }).expect(
      201,
    );
    const pending = await submit({ nik: "8888888888888888", email: "pending@example.com" }).expect(
      201,
    );
    const agent = await login();
    await agent.post(`/api/admin/permohonan/${String(first.body.id)}/start`).expect(200);
    await agent
      .post(`/api/admin/permohonan/${String(first.body.id)}/approve`)
      .field("admin_response", "Dokumen anggaran tersedia.")
      .expect(200);
    await agent.post(`/api/admin/permohonan/${String(second.body.id)}/start`).expect(200);
    await agent
      .post(`/api/admin/permohonan/${String(second.body.id)}/reject`)
      .send({ rejection_reason: "Informasi dikecualikan." })
      .expect(200);

    const archive = await request(server).get("/api/public/data-permohonan").expect(200);
    expect(archive.body.total).toBe(2);
    expect(archive.body.years).toHaveLength(1);
    expect(archive.body.items.map((item: { id: number }) => item.id)).not.toContain(
      pending.body.id,
    );
    for (const item of archive.body.items as Array<Record<string, unknown>>) {
      expect(Object.keys(item).sort()).toEqual(
        ["id", "ticket_number", "rincian_informasi", "status", "created_at", "processed_at"].sort(),
      );
      expect(item).not.toHaveProperty("admin_response");
      expect(item).not.toHaveProperty("rejection_reason");
    }
    const serialized = JSON.stringify(archive.body);
    expect(serialized).not.toContain(DRAFT.nama_lengkap);
    expect(serialized).not.toContain(DRAFT.nik);
    expect(serialized).not.toContain(DRAFT.email);

    const approved = await request(server)
      .get("/api/public/data-permohonan")
      .query({
        decision: "approved",
        search: "rincian informasi",
        year: String(archive.body.years[0]),
        page_size: "1",
      })
      .expect(200);
    expect(approved.body.total).toBe(1);
    expect(approved.body.items[0].status).toBe("approved");
    await request(server)
      .get("/api/public/data-permohonan")
      .query({ decision: "invalid" })
      .expect(422);
  });

  it("reports dashboard totals, activity, and recent records", async () => {
    const first = await submit().expect(201);
    const second = await submit({ nik: "9999999999999999", email: "lain@example.com" }).expect(201);
    const agent = await login();
    await agent.post(`/api/admin/permohonan/${String(second.body.id)}/start`).expect(200);
    await agent
      .post(`/api/admin/permohonan/${String(second.body.id)}/reject`)
      .send({ rejection_reason: "Permohonan tidak dapat dipenuhi." })
      .expect(200);

    const summary = await agent.get("/api/admin/dashboard/summary").expect(200);
    expect(summary.body).toEqual({
      total: 2,
      pending: 1,
      in_progress: 0,
      approved: 0,
      rejected: 1,
      objections_total: 0,
      objections_pending: 0,
      objections_in_progress: 0,
      objections_responded: 0,
    });
    const activity = await agent
      .get("/api/admin/dashboard/activity")
      .query({ days: "30" })
      .expect(200);
    expect(activity.body).toHaveLength(30);
    const recent = await agent.get("/api/admin/dashboard/recent").query({ limit: "1" }).expect(200);
    expect(recent.body).toHaveLength(1);

    const queue = await agent.get("/api/admin/permohonan").query({ status: "pending" }).expect(200);
    expect(queue.body.items.map((item: { id: number }) => item.id)).toEqual([first.body.id]);
    const history = await agent
      .get("/api/admin/permohonan")
      .query({ status: "approved,rejected" })
      .expect(200);
    expect(history.body.items.map((item: { id: number }) => item.id)).toEqual([second.body.id]);
  });

  it("records the first response once and keeps the final decision timestamps ordered", async () => {
    const submitted = await submit().expect(201);
    const agent = await login();

    const opened = await agent
      .get(`/api/admin/permohonan/${String(submitted.body.id)}`)
      .expect(200);
    expect(opened.body.status).toBe("pending");
    expect(opened.body.first_responded_at).toBeNull();
    expect(opened.body.server_now).toBeTruthy();

    const started = await agent
      .post(`/api/admin/permohonan/${String(submitted.body.id)}/start`)
      .expect(200);
    expect(started.body.status).toBe("in_progress");
    expect(started.body.first_responded_at).toBeTruthy();
    expect(started.body.first_responded_by_user_id).toBeTypeOf("number");

    const startedAgain = await agent
      .post(`/api/admin/permohonan/${String(submitted.body.id)}/start`)
      .expect(200);
    expect(startedAgain.body.first_responded_at).toBe(started.body.first_responded_at);
    expect(startedAgain.body.first_responded_by_user_id).toBe(
      started.body.first_responded_by_user_id,
    );

    const approved = await agent
      .post(`/api/admin/permohonan/${String(submitted.body.id)}/approve`)
      .field("admin_response", "Jawaban akhir untuk pemohon.")
      .expect(200);
    expect(approved.body.status).toBe("approved");
    expect(approved.body.first_responded_at).toBe(started.body.first_responded_at);
    expect(approved.body.processed_at).toBeTruthy();
    expect(new Date(approved.body.processed_at).getTime()).toBeGreaterThanOrEqual(
      new Date(approved.body.first_responded_at).getTime(),
    );
    expect(new Date(approved.body.first_responded_at).getTime()).toBeGreaterThanOrEqual(
      new Date(approved.body.created_at).getTime(),
    );

    await agent.post(`/api/admin/permohonan/${String(submitted.body.id)}/start`).expect(409);

    const publicStatus = await request(server)
      .post("/api/public/permohonan/status")
      .send({ ticket_number: submitted.body.ticket_number as string, nik: DRAFT.nik })
      .expect(200);
    expect(publicStatus.body.first_responded_at).toBe(started.body.first_responded_at);
    expect(publicStatus.body).not.toHaveProperty("first_responded_by_user_id");
  });

  it("keeps one first response when two officers start at almost the same time", async () => {
    const submitted = await submit().expect(201);
    const [firstOfficer, secondOfficer] = await Promise.all([login(), login()]);

    const [first, second] = await Promise.all([
      firstOfficer.post(`/api/admin/permohonan/${String(submitted.body.id)}/start`).expect(200),
      secondOfficer.post(`/api/admin/permohonan/${String(submitted.body.id)}/start`).expect(200),
    ]);
    expect(first.body.status).toBe("in_progress");
    expect(second.body.status).toBe("in_progress");
    expect(first.body.first_responded_at).toBe(second.body.first_responded_at);
    expect(first.body.first_responded_by_user_id).toBe(second.body.first_responded_by_user_id);

    const summary = await firstOfficer.get("/api/admin/dashboard/summary").expect(200);
    expect(summary.body.pending).toBe(0);
    expect(summary.body.in_progress).toBe(1);

    const performance = await firstOfficer
      .get("/api/admin/dashboard/performance")
      .query({ days: "30" })
      .expect(200);
    expect(performance.body.requests.first_response.count).toBe(1);
  });

  it("lets a different officer finish while preserving the first responder", async () => {
    const auth = app.get(AuthService);
    if (!(await auth.getUserByUsername("admin-second"))) {
      await auth.createUserWithPassword("admin-second", "password-second-123");
    }

    const submitted = await submit().expect(201);
    const firstOfficer = await login();
    const secondOfficer = await login("admin-second", "password-second-123");
    const firstIdentity = await firstOfficer.get("/api/auth/me").expect(200);
    const secondIdentity = await secondOfficer.get("/api/auth/me").expect(200);

    const started = await firstOfficer
      .post(`/api/admin/permohonan/${String(submitted.body.id)}/start`)
      .expect(200);

    const approved = await secondOfficer
      .post(`/api/admin/permohonan/${String(submitted.body.id)}/approve`)
      .field("admin_response", "Diputuskan oleh petugas kedua.")
      .expect(200);

    expect(approved.body.first_responded_at).toBe(started.body.first_responded_at);
    expect(approved.body.first_responded_by_user_id).toBe(firstIdentity.body.id);
    expect(approved.body.processed_by_user_id).toBe(secondIdentity.body.id);
    expect(approved.body.first_responded_by_user_id).not.toBe(approved.body.processed_by_user_id);
  });

  it("starts objections once and only then accepts the final response", async () => {
    const original = await submit().expect(201);
    const submitted = await submitObjection(original).expect(201);
    const agent = await login();

    await agent
      .post(`/api/admin/keberatan/${String(submitted.body.id)}/respond`)
      .send({ admin_response: "Belum boleh." })
      .expect(409);

    const started = await agent
      .post(`/api/admin/keberatan/${String(submitted.body.id)}/start`)
      .expect(200);
    expect(started.body.status).toBe("in_progress");
    const startedAgain = await agent
      .post(`/api/admin/keberatan/${String(submitted.body.id)}/start`)
      .expect(200);
    expect(startedAgain.body.first_responded_at).toBe(started.body.first_responded_at);

    const responded = await agent
      .post(`/api/admin/keberatan/${String(submitted.body.id)}/respond`)
      .send({ admin_response: "Keberatan telah ditelaah." })
      .expect(200);
    expect(responded.body.status).toBe("responded");
    expect(responded.body.first_responded_at).toBe(started.body.first_responded_at);
    expect(responded.body.processed_at).toBeTruthy();
    await agent.post(`/api/admin/keberatan/${String(submitted.body.id)}/start`).expect(409);
  });

  it("reports per-service performance averages with sample counts", async () => {
    const approved = await submit().expect(201);
    const inProgress = await submit({
      nik: "9999999999999999",
      email: "kedua@example.com",
    }).expect(201);
    const agent = await login();

    await dataSource.query(
      "UPDATE ppid.permohonan_informasi SET created_at = now() - interval '9 hours', " +
        "first_responded_at = now() - interval '8 hours', processed_at = now() - interval '1 hour', " +
        "updated_at = now(), status = 'approved' WHERE id = $1",
      [approved.body.id],
    );
    await dataSource.query(
      "UPDATE ppid.permohonan_informasi SET created_at = now() - interval '4 hours', " +
        "first_responded_at = now() - interval '1 hour', updated_at = now(), " +
        "status = 'in_progress' WHERE id = $1",
      [inProgress.body.id],
    );

    const objection = await submitObjection(approved).expect(201);
    await dataSource.query(
      "UPDATE ppid.keberatan_informasi SET created_at = now() - interval '20 hours', " +
        "first_responded_at = now() - interval '16 hours', processed_at = now() - interval '10 hours', " +
        "updated_at = now(), status = 'responded' WHERE id = $1",
      [objection.body.id],
    );

    const performance = await agent
      .get("/api/admin/dashboard/performance")
      .query({ days: "30" })
      .expect(200);
    expect(performance.body.days).toBe(30);
    expect(performance.body.period.start).toBeTruthy();
    expect(performance.body.period.end).toBeTruthy();
    expect(performance.body.requests.first_response.count).toBe(2);
    expect(performance.body.requests.first_response.average_seconds).toBeCloseTo(7_200, 3);
    expect(performance.body.requests.resolution.count).toBe(1);
    expect(performance.body.requests.resolution.average_seconds).toBeCloseTo(28_800, 3);
    expect(performance.body.objections.first_response.count).toBe(1);
    expect(performance.body.objections.first_response.average_seconds).toBeCloseTo(14_400, 3);
    expect(performance.body.objections.resolution.count).toBe(1);
    expect(performance.body.objections.resolution.average_seconds).toBeCloseTo(36_000, 3);

    await agent.get("/api/admin/dashboard/performance").query({ days: "14" }).expect(422);
  });

  it("uses the WIB reporting window and keeps legacy tickets without a first response", async () => {
    const legacy = await submit().expect(201);
    const included = await submit({ nik: "9999999999999999", email: "batas@example.com" }).expect(
      201,
    );
    const excluded = await submit({ nik: "8888888888888888", email: "luar@example.com" }).expect(
      201,
    );
    const agent = await login();

    const now = new Date();
    const shifted = new Date(now.getTime() + 7 * 60 * 60 * 1000);
    const todayUtc = Date.UTC(
      shifted.getUTCFullYear(),
      shifted.getUTCMonth(),
      shifted.getUTCDate(),
    );
    const windowStart = new Date(todayUtc - 6 * 24 * 60 * 60 * 1000 - 7 * 60 * 60 * 1000);

    await dataSource.query(
      "UPDATE ppid.permohonan_informasi SET created_at = now() - interval '10 hours', " +
        "first_responded_at = NULL, processed_at = now() - interval '2 hours', " +
        "updated_at = now(), status = 'approved' WHERE id = $1",
      [legacy.body.id],
    );
    await dataSource.query(
      "UPDATE ppid.permohonan_informasi SET created_at = $2, first_responded_at = $3, " +
        "updated_at = now(), status = 'in_progress' WHERE id = $1",
      [included.body.id, new Date(windowStart.getTime() - 2 * 60 * 60 * 1000), windowStart],
    );
    await dataSource.query(
      "UPDATE ppid.permohonan_informasi SET created_at = $2, first_responded_at = $3, " +
        "updated_at = now(), status = 'in_progress' WHERE id = $1",
      [
        excluded.body.id,
        new Date(windowStart.getTime() - 3 * 60 * 60 * 1000),
        new Date(windowStart.getTime() - 1),
      ],
    );

    const performance = await agent
      .get("/api/admin/dashboard/performance")
      .query({ days: "7" })
      .expect(200);
    expect(performance.body.requests.first_response.count).toBe(1);
    expect(performance.body.requests.first_response.average_seconds).toBeCloseTo(7_200, 3);
    expect(performance.body.requests.resolution.count).toBe(1);
    expect(performance.body.requests.resolution.average_seconds).toBeCloseTo(28_800, 3);

    const detail = await agent.get(`/api/admin/permohonan/${String(legacy.body.id)}`).expect(200);
    expect(detail.body.first_responded_at).toBeNull();
    expect(detail.body.processed_at).toBeTruthy();
  });

  it("counts rejected requests and responded objections separately", async () => {
    const rejected = await submit().expect(201);
    const agent = await login();
    await agent.post(`/api/admin/permohonan/${String(rejected.body.id)}/start`).expect(200);
    await agent
      .post(`/api/admin/permohonan/${String(rejected.body.id)}/reject`)
      .send({ rejection_reason: "Informasi dikecualikan." })
      .expect(200);

    const objectionParent = await submit({
      nik: "9999999999999999",
      email: DRAFT.email,
    }).expect(201);
    const objection = await submitObjection(objectionParent).expect(201);
    await agent.post(`/api/admin/keberatan/${String(objection.body.id)}/start`).expect(200);
    await agent
      .post(`/api/admin/keberatan/${String(objection.body.id)}/respond`)
      .send({ admin_response: "Tanggapan akhir." })
      .expect(200);

    const performance = await agent
      .get("/api/admin/dashboard/performance")
      .query({ days: "30" })
      .expect(200);
    expect(performance.body.requests.resolution.count).toBe(1);
    expect(performance.body.objections.resolution.count).toBe(1);
    expect(performance.body.objections.first_response.count).toBe(1);
  });

  it("authenticates integration calls and validates drafts without writing", async () => {
    await request(server)
      .post("/integration/v1/information-requests/validate")
      .send(DRAFT)
      .expect(401);
    await request(server)
      .post("/integration/v1/information-requests/validate")
      .set("Authorization", "Bearer wrong-token-value-that-is-wrong")
      .send(DRAFT)
      .expect(401);

    const valid = await integration("/information-requests/validate").send(DRAFT).expect(200);
    expect(valid.body).toEqual({
      valid: true,
      missing_fields: [],
      issues: [],
      required_documents: [],
    });
    const research = await integration("/information-requests/validate")
      .send({ ...DRAFT, tujuan_penggunaan: "Untuk menyusun skripsi." })
      .expect(200);
    expect(research.body).toMatchObject({ valid: true, required_documents: ["tor"] });
    const invalid = await integration("/information-requests/validate")
      .send({ ...DRAFT, email: "bukan-email" })
      .expect(200);
    expect(invalid.body.valid).toBe(false);
    expect(invalid.body.missing_fields).toContain("email");

    const objection = await integration("/objections/validate")
      .send({ ...OBJECTION_DRAFT, nomor_permohonan: "PPID-NOT-FOUND" })
      .expect(200);
    expect(objection.body.valid).toBe(false);
    expect(objection.body.issues.length).toBeGreaterThan(0);
  });

  it("creates integration requests idempotently and reconciles them", async () => {
    const first = await createIntegrationRequest("create-test-key").expect(201);
    expect(first.body.status).toBe("submitted");
    expect(first.body.ticket_number).not.toContain("PENDING");

    const duplicate = await createIntegrationRequest("create-test-key").expect(200);
    expect(duplicate.body).toEqual({
      status: "duplicate",
      ticket_number: first.body.ticket_number,
    });

    const conflict = await createIntegrationRequest("create-test-key", {
      ...DRAFT,
      rincian_informasi: "Informasi yang berbeda sama sekali",
    }).expect(409);
    expect(conflict.body).toEqual({ detail: "IDEMPOTENCY_CONFLICT" });

    await integration("/information-requests").send(DRAFT).expect(400);

    const reconciled = await integration("/information-requests/reconcile")
      .send({ idempotency_key: "create-test-key" })
      .expect(200);
    expect(reconciled.body.ticket_number).toBe(first.body.ticket_number);
    expect(reconciled.body.status).toBe("pending");
    expect(reconciled.body).not.toHaveProperty("nik");

    const unknown = await integration("/information-requests/reconcile")
      .send({ idempotency_key: "unknown-key-never-used" })
      .expect(404);
    expect(unknown.body).toEqual({ detail: "IDEMPOTENCY_NOT_FOUND" });
  });

  it("supports multipart integration creates and detects changed attachments", async () => {
    const key = "multipart-dup-key";
    const draftJson = JSON.stringify(DRAFT);
    const first = await integration("/information-requests")
      .set("Idempotency-Key", key)
      .field("draft", draftJson)
      .attach("ktp", PDF, { filename: "ktp.pdf", contentType: "application/pdf" })
      .expect(201);
    expect(first.body.status).toBe("submitted");

    const duplicate = await integration("/information-requests")
      .set("Idempotency-Key", key)
      .field("draft", draftJson)
      .attach("ktp", PDF, { filename: "ktp.pdf", contentType: "application/pdf" })
      .expect(200);
    expect(duplicate.body.status).toBe("duplicate");

    await integration("/information-requests")
      .set("Idempotency-Key", key)
      .field("draft", draftJson)
      .attach("ktp", Buffer.concat([PDF, Buffer.from("%different")]), {
        filename: "ktp.pdf",
        contentType: "application/pdf",
      })
      .expect(409, { detail: "IDEMPOTENCY_CONFLICT" });

    await integration("/information-requests")
      .set("Idempotency-Key", "invalid-file-key")
      .field("draft", draftJson)
      .attach("ktp", Buffer.from("fake-content"), {
        filename: "ktp.exe",
        contentType: "application/x-msdownload",
      })
      .expect(422);

    await integration("/information-requests")
      .set("Idempotency-Key", "large-file-key")
      .field("draft", draftJson)
      .attach("ktp", Buffer.alloc(6 * 1024 * 1024, 120), {
        filename: "ktp.pdf",
        contentType: "application/pdf",
      })
      .expect(413);

    await integration("/information-requests")
      .set("Idempotency-Key", "missing-ktp-key")
      .field("draft", draftJson)
      .expect(422);

    await integration("/information-requests")
      .set("Idempotency-Key", "with-tor-key")
      .field("draft", draftJson)
      .attach("ktp", PDF, { filename: "ktp.pdf", contentType: "application/pdf" })
      .attach("tor", PDF, { filename: "tor.pdf", contentType: "application/pdf" })
      .expect(201);
  });

  it("looks up requests by ticket and paginates NIK lookups", async () => {
    const created = await createIntegrationRequest("lookup-test-1").expect(201);
    const lookup = await integration("/information-requests/lookup")
      .send({ ticket_number: created.body.ticket_number })
      .expect(200);
    expect(lookup.body).toMatchObject({
      page: 1,
      page_size: 1,
      total_items: 1,
      total_pages: 1,
    });
    expect(lookup.body.items[0].record_type).toBe("information_request");
    expect(lookup.body.items[0].ticket_number).toBe(created.body.ticket_number);
    expect(lookup.body.items[0]).not.toHaveProperty("nik");

    const missing = await integration("/information-requests/lookup")
      .send({ ticket_number: "missing-ticket" })
      .expect(200);
    expect(missing.body).toEqual({
      items: [],
      server_now: expect.any(String),
      page: 1,
      page_size: 1,
      total_items: 0,
      total_pages: 0,
    });

    const tickets: string[] = [];
    for (let index = 0; index < 6; index++) {
      const result = await createIntegrationRequest(`multi-lookup-${String(index)}`, {
        ...DRAFT,
        nik: "9876543210987654",
        email: `multi${String(index)}@example.com`,
      }).expect(201);
      tickets.push(result.body.ticket_number as string);
    }

    const firstPage = await integration("/information-requests/lookup")
      .send({ nik: "9876543210987654", page: 1, page_size: 3 })
      .expect(200);
    expect(firstPage.body.total_items).toBe(6);
    expect(firstPage.body.total_pages).toBe(2);
    expect(
      firstPage.body.items.map((item: { ticket_number: string }) => item.ticket_number),
    ).toEqual(tickets.slice().reverse().slice(0, 3));

    await integration("/information-requests/lookup")
      .send({ ticket_number: "PPID-001", nik: DRAFT.nik })
      .expect(422);
    await integration("/information-requests/lookup")
      .send({ ticket_number: "PPID-001", page: 2 })
      .expect(422);
    await integration("/information-requests/lookup").send({}).expect(422);
  });

  it("creates objections idempotently and exposes them through ticket lookup", async () => {
    const requestCreated = await createIntegrationRequest("objection-parent-key").expect(201);
    const parentTicket = requestCreated.body.ticket_number as string;
    const draft = { ...OBJECTION_DRAFT, nomor_permohonan: parentTicket };
    delete (draft as { pernyataan_disetujui?: string | undefined }).pernyataan_disetujui;

    const first = await integration("/objections")
      .set("Idempotency-Key", "objection-create-key")
      .send(draft)
      .expect(201);
    expect(first.body.status).toBe("submitted");
    const ticket = first.body.ticket_number as string;

    const duplicate = await integration("/objections")
      .set("Idempotency-Key", "objection-create-key")
      .send(draft)
      .expect(200);
    expect(duplicate.body).toEqual({ status: "duplicate", ticket_number: ticket });

    const conflict = await integration("/objections")
      .set("Idempotency-Key", "objection-create-key")
      .send({ ...draft, alasan_keberatan: "Alasan keberatan yang berbeda dari sebelumnya." })
      .expect(409);
    expect(conflict.body).toEqual({ detail: "IDEMPOTENCY_CONFLICT" });

    const lookup = await integration("/information-requests/lookup")
      .send({ ticket_number: ticket })
      .expect(200);
    expect(lookup.body.items[0].record_type).toBe("objection");
    expect(lookup.body.items[0].parent_ticket_number).toBe(parentTicket);
    expect(lookup.body.items[0].objection_type).toBe(draft.jenis_keberatan);
    expect(lookup.body.items[0]).not.toHaveProperty("nik");

    const mismatch = await createIntegrationRequest("objection-identity-parent").expect(201);
    await integration("/objections")
      .set("Idempotency-Key", "objection-identity-key")
      .send({
        ...draft,
        nomor_permohonan: mismatch.body.ticket_number,
        email: "orang-lain@example.com",
      })
      .expect(404);
  });

  it("supports integration public search and statistics after a decision", async () => {
    const submitted = await submit().expect(201);
    const agent = await login();
    await agent.post(`/api/admin/permohonan/${String(submitted.body.id)}/start`).expect(200);
    await agent
      .post(`/api/admin/permohonan/${String(submitted.body.id)}/approve`)
      .field("admin_response", "Informasi tersedia untuk publik.")
      .expect(200);

    const search = await integration("/public-information/search")
      .send({ search: "rincian informasi", decision: "approved", page: 1, page_size: 10 })
      .expect(200);
    expect(search.body.total).toBe(1);
    expect(search.body.items[0].status).toBe("approved");
    expect(Object.keys(search.body.items[0]).sort()).toEqual(
      ["ticket_number", "rincian_informasi", "status", "created_at", "processed_at"].sort(),
    );

    const statistics = await integration("/statistics").send({}).expect(200);
    expect(statistics.body.information_requests).toEqual({
      total: 1,
      pending: 0,
      in_progress: 0,
      approved: 1,
      rejected: 0,
    });
    expect(statistics.body.objections).toEqual({
      total: 0,
      pending: 0,
      in_progress: 0,
      responded: 0,
    });
    await integration("/statistics").send({ unexpected: true }).expect(422);
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
