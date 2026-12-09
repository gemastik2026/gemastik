import { CheckCircle2, Database, ShieldCheck } from "lucide-react";

export const PPID_SKILL_PREVIEW_KEYS = [
  "Permohonan Informasi Publik",
  "Pelacakan Status Permohonan",
  "Pengajuan Keberatan",
] as const;

export type PpidSkillPreviewKey = (typeof PPID_SKILL_PREVIEW_KEYS)[number];

const PPID_SKILL_PREVIEW_NAMES: Record<string, PpidSkillPreviewKey | undefined> = {
  "permohonan-informasi-publik": "Permohonan Informasi Publik",
  "pelacakan-status-permohonan": "Pelacakan Status Permohonan",
  "pengajuan-keberatan": "Pengajuan Keberatan",
};

type PreviewTranscript = {
  userMessage: string;
  assistantMessage: string;
  tool: string;
  toolDetail: string;
  result: string;
};

const PREVIEWS: Record<PpidSkillPreviewKey, PreviewTranscript> = {
  "Permohonan Informasi Publik": {
    userMessage: "Saya ingin meminta data realisasi APBD tahun 2025.",
    assistantMessage:
      "Saya bantu menyiapkan draf permohonan. Data pemohon dan rincian informasi akan diperiksa terlebih dahulu.",
    tool: "ppid.validate_information_request",
    toolDetail: "Contoh pemeriksaan kelengkapan draf permohonan",
    result:
      "Contoh hasil: draf lengkap dan siap ditinjau. Di layanan sebenarnya, permohonan baru diregistrasikan setelah persetujuan dan konfirmasi eksplisit.",
  },
  "Pelacakan Status Permohonan": {
    userMessage: "Cek status permohonan PPID-2026-00128.",
    assistantMessage: "Saya akan memeriksa status berdasarkan nomor registrasi yang Anda berikan.",
    tool: "ppid.lookup_status",
    toolDetail: "Contoh pengambilan status berdasarkan nomor registrasi",
    result:
      "Contoh status: permohonan sedang diverifikasi oleh PPID Pelaksana. Tidak ada dokumen tambahan yang perlu dilengkapi.",
  },
  "Pengajuan Keberatan": {
    userMessage: "Saya ingin mengajukan keberatan atas permohonan yang ditolak.",
    assistantMessage:
      "Saya akan memeriksa permohonan awal sebelum membantu menyusun dasar keberatan.",
    tool: "ppid.lookup_status",
    toolDetail: "Contoh verifikasi permohonan awal",
    result:
      "Contoh hasil: draf keberatan siap ditinjau. Pengajuan sebenarnya baru diregistrasikan setelah persetujuan dan konfirmasi eksplisit.",
  },
};

export function getPpidSkillPreviewKey(skillName: string): PpidSkillPreviewKey | null {
  return (
    PPID_SKILL_PREVIEW_KEYS.find((key) => key === skillName) ??
    PPID_SKILL_PREVIEW_NAMES[skillName] ??
    null
  );
}

function ToolReceipt({ tool, detail }: { tool: string; detail: string }) {
  return (
    <div
      className="flex items-start gap-3 rounded-lg border border-primary/20 bg-primary/5 px-3 py-2.5 text-sm"
      data-testid="ppid-preview-tool-receipt"
      role="status"
    >
      <Database aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted-foreground">Contoh langkah layanan PPID</p>
        <p className="mt-0.5 break-all font-mono text-xs font-semibold text-foreground">{tool}</p>
        <p className="mt-1 text-xs text-muted-foreground">{detail}</p>
      </div>
      <CheckCircle2 aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
    </div>
  );
}

export function PpidSkillConversationPreview({ skillName }: { skillName: PpidSkillPreviewKey }) {
  const preview = PREVIEWS[skillName];

  return (
    <section
      aria-labelledby="ppid-preview-heading"
      className="mx-auto flex max-w-3xl flex-col gap-4"
    >
      <div>
        <p className="text-sm font-medium text-primary">Demo percakapan</p>
        <h2 id="ppid-preview-heading" className="mt-1 text-xl font-semibold tracking-tight">
          {skillName}
        </h2>
      </div>

      <div
        className="flex items-start gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-sm text-foreground"
        role="note"
      >
        <ShieldCheck
          aria-hidden="true"
          className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300"
        />
        <div>
          <p className="font-medium">Pratinjau alur—tidak mengirim data</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Pesan, hasil, dan tanda terima di bawah adalah contoh statis. Pratinjau ini tidak
            terhubung ke layanan PPID.
          </p>
        </div>
      </div>

      <div className="flex flex-col gap-3 rounded-xl border bg-muted/20 p-4">
        <div className="ml-auto max-w-[85%] rounded-2xl rounded-br-md bg-primary px-3 py-2 text-sm text-primary-foreground">
          {preview.userMessage}
        </div>
        <div className="max-w-[85%] rounded-2xl rounded-bl-md border bg-background px-3 py-2 text-sm text-foreground shadow-sm">
          {preview.assistantMessage}
        </div>
        <ToolReceipt tool={preview.tool} detail={preview.toolDetail} />
        <div className="max-w-[85%] rounded-2xl rounded-bl-md border bg-background px-3 py-2 text-sm text-foreground shadow-sm">
          <p className="font-medium">Hasil contoh</p>
          <p className="mt-1 text-muted-foreground">{preview.result}</p>
        </div>
      </div>
    </section>
  );
}
