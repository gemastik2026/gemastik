import { z } from "zod";

const applicationStatusSchema = z.enum(["pending", "in_progress", "approved", "rejected"]);
const objectionStatusSchema = z.enum(["pending", "in_progress", "responded"]);

export const authUserSchema = z.object({
  id: z.number().optional(),
  id_user: z.number().optional(),
  username: z.string(),
});

export const applicationFileSchema = z.object({
  id: z.number(),
  jenis_berkas: z.string(),
  nama_file_asli: z.string(),
  tipe_mime: z.string(),
  ukuran_file: z.number(),
  uploaded_at: z.string(),
});

export const applicationSummarySchema = z.object({
  id: z.number(),
  ticket_number: z.string(),
  nama_lengkap: z.string(),
  rincian_informasi: z.string(),
  status: applicationStatusSchema,
  created_at: z.string(),
  first_responded_at: z.string().nullable(),
  processed_at: z.string().nullable(),
});

export const applicationDetailSchema = applicationSummarySchema.extend({
  nik: z.string(),
  alamat: z.string(),
  pekerjaan: z.string(),
  no_telpon: z.string(),
  email: z.string(),
  tujuan_penggunaan: z.string(),
  cara_memperoleh: z.string(),
  cara_mendapatkan_salinan: z.string(),
  admin_response: z.string().nullable(),
  rejection_reason: z.string().nullable(),
  first_responded_by_user_id: z.number().nullable(),
  processed_by_user_id: z.number().nullable(),
  updated_at: z.string(),
  server_now: z.string().optional(),
  berkas: z.array(applicationFileSchema),
});

export const objectionFileSchema = z.object({
  id: z.number(),
  jenis_berkas: z.string().optional(),
  nama_file_asli: z.string(),
  tipe_mime: z.string(),
  ukuran_file: z.number(),
  uploaded_at: z.string(),
});

export const objectionSummarySchema = z.object({
  id: z.number(),
  ticket_number: z.string(),
  nomor_permohonan: z.string(),
  nama_lengkap: z.string(),
  jenis_keberatan: z.string(),
  status: objectionStatusSchema,
  created_at: z.string(),
  first_responded_at: z.string().nullable(),
  processed_at: z.string().nullable(),
});

export const objectionDetailSchema = objectionSummarySchema.extend({
  permohonan_id: z.number(),
  alamat: z.string(),
  no_telpon: z.string(),
  email: z.string(),
  alasan_keberatan: z.string(),
  kasus_posisi: z.string(),
  pernyataan_disetujui: z.boolean(),
  admin_response: z.string().nullable(),
  first_responded_by_user_id: z.number().nullable(),
  processed_by_user_id: z.number().nullable(),
  updated_at: z.string(),
  server_now: z.string().optional(),
  berkas: objectionFileSchema.nullable(),
  berkas_items: z.array(objectionFileSchema).optional(),
});

export const applicationPageSchema = z.object({
  items: z.array(applicationSummarySchema),
  total: z.number(),
  skip: z.number().optional(),
  limit: z.number().optional(),
  page: z.number().optional(),
  page_size: z.number().optional(),
  server_now: z.string().optional(),
  categories: z.array(z.string()).optional(),
});

export const objectionPageSchema = z.object({
  items: z.array(objectionSummarySchema),
  total: z.number(),
  skip: z.number().optional(),
  limit: z.number().optional(),
  page: z.number().optional(),
  page_size: z.number().optional(),
  server_now: z.string().optional(),
  categories: z.array(z.string()).optional(),
});

export const dashboardStatsSchema = z.object({
  total: z.number(),
  pending: z.number(),
  in_progress: z.number(),
  approved: z.number(),
  rejected: z.number(),
  objections_total: z.number(),
  objections_pending: z.number(),
  objections_in_progress: z.number(),
  objections_responded: z.number(),
});

export const dashboardActivityPointSchema = z.object({
  date: z.string(),
  requests: z.number(),
  objections: z.number(),
});

const performanceMetricSchema = z.object({
  average_seconds: z.number().nullable(),
  count: z.number(),
});
const servicePerformanceSchema = z.object({
  first_response: performanceMetricSchema,
  resolution: performanceMetricSchema,
});

export const dashboardPerformanceSchema = z.object({
  days: z.number(),
  period: z.object({ start: z.string(), end: z.string() }),
  requests: servicePerformanceSchema,
  objections: servicePerformanceSchema,
});

export const authLoginResponseSchema = z.object({
  message: z.string(),
  user: authUserSchema,
});
