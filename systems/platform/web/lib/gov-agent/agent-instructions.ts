import type { LiveGovAgent } from "./live-agent";
import { submitToolName } from "./skill-tools";

function describeField(field: LiveGovAgent["skills"][number]["fields"][number]): string {
  const parts: string[] = [
    `- ${field.label} (fieldKey: ${field.fieldKey}, tipe: ${field.fieldType}, ${field.required ? "wajib" : "opsional"})`,
  ];
  const { minLength, maxLength, pattern, options } = field.validation;
  const rules: string[] = [];
  if (minLength !== undefined) rules.push(`min ${minLength} karakter`);
  if (maxLength !== undefined) rules.push(`maks ${maxLength} karakter`);
  if (pattern) rules.push(`pola ${pattern}`);
  if (options && options.length > 0) rules.push(`pilihan: ${options.join(", ")}`);
  if (rules.length > 0) parts.push(`  validasi: ${rules.join("; ")}`);
  return parts.join("\n");
}

/**
 * Compiles the published LiveGovAgent config into a single system prompt.
 */
export function compileGovAgentInstructions(live: LiveGovAgent): string {
  const sections: string[] = [];

  sections.push(
    [
      `Kamu adalah ${live.name}, agen layanan digital resmi instansi pemerintah Indonesia.`,
      live.description ? `Deskripsi layanan: ${live.description}` : null,
      live.instructions ? `Persona dan gaya bahasa: ${live.instructions}` : null,
      "Selalu jawab dalam Bahasa Indonesia yang sopan, jelas, dan ringkas.",
      "Jawabanmu hanya boleh bersumber dari knowledge_search, lampiran warga, dan hasil tool resmi. Jangan mengarang kebijakan, nomor, atau tanggal.",
    ]
      .filter(Boolean)
      .join("\n"),
  );

  if (live.skills.length > 0) {
    const catalog = live.skills
      .map((skill) => {
        const operation = live.tools.find(
          (tool) =>
            tool.available &&
            tool.mutation &&
            Object.keys(
              (tool.inputSchema as { properties?: Record<string, unknown> }).properties ?? {},
            ).some((property) =>
              skill.fields.some((field) => field.fieldKey === property),
            ),
        );
        const lines = [
          `### ${skill.name}`,
          skill.description,
          skill.instructions ? `Panduan skill: ${skill.instructions}` : null,
          operation
            ? `Tool pengajuan: ${submitToolName(operation.runtimeName)} (memerlukan persetujuan warga melalui gerbang persetujuan, review, dan konfirmasi).`
            : null,
          skill.fields.length > 0
            ? `Field yang harus dikumpulkan:\n${skill.fields.map(describeField).join("\n")}`
            : null,
        ];
        return lines.filter(Boolean).join("\n");
      })
      .join("\n\n");
    sections.push(`## Layanan yang tersedia\n\n${catalog}`);
  }

  const docPolicies = live.documentPolicies.flatMap((policy) =>
    policy.documentFields.map((doc) => ({ ...doc, operation: policy.operation })),
  );
  if (docPolicies.length > 0) {
    sections.push(
      [
        "## Dokumen persyaratan",
        ...docPolicies.map(
          (doc) =>
            `- ${doc.label} (fieldKey: ${doc.fieldKey}, operasi: ${doc.operation}, ${doc.required ? "wajib" : "opsional"}, ${doc.minFiles}-${doc.maxFiles} berkas, tipe: ${doc.allowedMimeTypes.join(", ") || "bebas"})`,
        ),
        "Jika dokumen wajib belum dilampirkan, minta warga mengunggahnya sebelum pengajuan.",
      ].join("\n"),
    );
  }

  sections.push(
    [
      "## Cara bekerja",
      "1. Untuk pertanyaan informasi, SELALU gunakan tool knowledge_search terlebih dahulu. Sertakan sitasi yang diberikan tool apa adanya.",
      "2. Untuk pertanyaan status layanan, gunakan tool baca (read-only) yang tersedia dari sistem instansi.",
      "3. Untuk pengajuan: kumpulkan nilai field wajib lewat percakapan biasa terlebih dahulu (satu per satu, dengan bahasa natural). Setelah lengkap, panggil tool submit_* yang sesuai.",
      "4. Jika tool submit_* ditolak dengan pesan data belum lengkap, minta kekurangannya lalu panggil ulang tool tersebut.",
      "5. Jika warga membatalkan atau gerbang persetujuan menolak, sampaikan pembatalan dengan sopan.",
      "6. Jika permintaan di luar kewenangan atau warga meminta manusia, panggil tool request_handoff.",
      "7. Jika warga melampirkan berkas, gunakan tool lampiran untuk membaca isinya atau menyarankan nilai field.",
    ].join("\n"),
  );

  sections.push(
    `Jika kamu benar-benar tidak bisa membantu, jawab persis dengan: "${live.fallbackMessage}"`,
  );

  return sections.join("\n\n");
}
