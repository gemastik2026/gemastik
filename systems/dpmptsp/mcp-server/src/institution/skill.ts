import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createHash } from "node:crypto";
import { z } from "zod";

type Service = {
  code: string;
  name: string;
  description: string;
  documentPolicy: Record<
    string,
    { required: boolean; format: readonly string[]; maxBytes: number }
  >;
};

type Config = {
  institution: string;
  displayName: string;
  services: readonly Service[];
};

function humanize(value: string): string {
  return value.replaceAll("_", " ").replace(/^[a-z]/, (character) => character.toUpperCase());
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function institutionSkill(config: Config) {
  const serviceLines = config.services
    .map(
      (service) =>
        `### ${service.name} (${service.code})\n${service.description}\nDokumen: ${
          Object.entries(service.documentPolicy)
            .map(
              ([key, policy]) =>
                `${humanize(key)} (${policy.required ? "wajib" : "opsional"}, ${policy.format.join(
                  "/",
                )}, maks ${String(Math.floor(policy.maxBytes / 1024 / 1024))} MiB)`,
            )
            .join("; ") || "tidak ada"
        }.`,
    )
    .join("\n\n");
  const instructions = `# Layanan ${config.displayName}

## Peran
Bantu warga memilih layanan, memahami persyaratan, dan menyiapkan pengajuan
kepada ${config.displayName}. Panduan ini dimiliki MCP ${config.displayName};
platform hanya memuat instruksi dan menampilkan review.

## Langkah percakapan
1. Panggil ${config.institution}.list_services bila warga belum menyebut layanan.
2. Panggil ${config.institution}.get_requirements untuk layanan yang dipilih.
3. Kumpulkan field wajib. Panggil tool validasi layanan segera setelah draf
   tersedia; jangan menunggu sampai semua berkas diunggah.
4. Minta warga memilih setiap berkas dari percakapan. Jangan mengirim berkas
   yang tidak dipilih, dan jangan memakai berkas milik instansi lain.
5. Platform menampilkan izin berbagi berkas lalu kartu review. Hanya tombol
   kirim pada kartu review yang boleh menghasilkan transaksi.
6. Sampaikan nomor tiket hanya dari hasil tool. Untuk status, panggil
   ${config.institution}.get_application_status.

## Layanan
${serviceLines}
`;
  const uri = `skill://${config.institution}/layanan-warga/SKILL.md`;
  return {
    uri,
    name: "layanan-warga",
    description: `Panduan layanan warga ${config.displayName}.`,
    instructions,
    digest: digest(instructions),
    resources: [] as Array<{
      uri: string;
      path: string;
      mimeType: string;
      byteSize: number;
      content: string;
    }>,
  };
}

export function reviewMetadata(config: Config, service: Service) {
  return {
    schemaVersion: 1,
    serviceName: service.name,
    action: `Kirim pengajuan ${service.name}`,
    consequence: `Setelah dikirim, ${config.displayName} mencatat pengajuan resmi dan menerbitkan nomor tiket. Data dan dokumen yang dipilih akan dibagikan kepada ${config.displayName}.`,
    draftShape: "payload_documents",
    fields: [],
    documents: Object.entries(service.documentPolicy).map(([fieldKey, policy]) => ({
      fieldKey,
      label: humanize(fieldKey),
      required: policy.required,
    })),
    expiresInSeconds: 1_800,
  };
}

const listRequestSchema = z.object({
  method: z.literal("skills/list"),
  params: z.object({ cursor: z.string().optional() }).optional(),
});
const getRequestSchema = z.object({
  method: z.literal("skills/get"),
  params: z.object({ uri: z.string().min(1) }),
});

export function registerInstitutionSkill(server: McpServer, config: Config): void {
  const skill = institutionSkill(config);
  server.registerResource(
    skill.name,
    skill.uri,
    {
      title: skill.name,
      description: skill.description,
      mimeType: "text/markdown",
    },
    () => ({
      contents: [{ uri: skill.uri, mimeType: "text/markdown", text: skill.instructions }],
    }),
  );
  server.server.setRequestHandler(listRequestSchema as never, () => ({
    skills: [
      {
        uri: skill.uri,
        name: skill.name,
        description: skill.description,
        digest: skill.digest,
      },
    ],
  }));
  server.server.setRequestHandler(
    getRequestSchema as never,
    (request: { params: { uri: string } }) => {
      if (request.params.uri !== skill.uri) throw new Error("SKILL_NOT_FOUND");
      return {
        skill: {
          uri: skill.uri,
          name: skill.name,
          description: skill.description,
          digest: skill.digest,
          instructions: skill.instructions,
          resources: skill.resources,
        },
      };
    },
  );
}
