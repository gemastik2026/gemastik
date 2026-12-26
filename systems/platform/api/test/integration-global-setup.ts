export default function integrationEnvironmentGuard(): void {
  const databaseUrl = process.env["DATABASE_URL_TEST"]?.trim();
  if (databaseUrl) return;
  if (process.env["ALLOW_SKIP_INTEGRATION"] === "1") return;
  throw new Error(
    "DATABASE_URL_TEST wajib diisi untuk menjalankan tes integrasi Platform API. " +
      "Jalankan lewat `npm run test:integration` dari root atau workspace " +
      "@gemastik/platform-api, atau set ALLOW_SKIP_INTEGRATION=1 untuk melewati " +
      "tes integrasi secara eksplisit.",
  );
}
