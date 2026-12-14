"use client";

import { Clock3, FileCheck2, Pencil, Send, ShieldCheck, X } from "lucide-react";
import type { PromptDescriptor } from "@/lib/gov-agent/contracts";

type ReviewPrompt = Extract<
  PromptDescriptor,
  { kind: "review" | "review_consent" | "confirmation" | "service_offer" }
>;

type ReviewCardProps = {
  prompt: ReviewPrompt;
  disabled?: boolean;
  onDecision: (accepted: boolean) => void;
  onCancel: () => void;
  onEdit?: () => void;
};

function formatExpiry(value: string | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
    day: "numeric",
    month: "short",
  }).format(date);
}

function kindCopy(kind: ReviewPrompt["kind"]): { title: string; note: string } {
  if (kind === "service_offer") {
    return {
      title: "Pilih layanan",
      note: "Aktivasi layanan hanya membuka akses layanan. Pengiriman berkas dan pengajuan tetap memerlukan persetujuan terpisah.",
    };
  }
  if (kind === "review_consent") {
    return {
      title: "Izin berbagi dokumen",
      note: "Dokumen berikut hanya dikirim ke instansi yang tercantum setelah Anda menyetujui.",
    };
  }
  if (kind === "confirmation") {
    return {
      title: "Konfirmasi pengiriman",
      note: "Periksa kembali. Setelah dikirim, instansi akan mencatat transaksi resmi.",
    };
  }
  return {
    title: "Review pengajuan",
    note: "Pastikan isian dan dokumen sudah benar sebelum dikirim ke instansi.",
  };
}

export function ReviewCard({ prompt, disabled, onDecision, onCancel, onEdit }: ReviewCardProps) {
  const copy = kindCopy(prompt.kind);
  const expiry = formatExpiry(prompt.expiresAt);
  const fields = "fields" in prompt ? prompt.fields : [];
  const attachments = "attachments" in prompt ? (prompt.attachments ?? []) : [];
  const documents = "documents" in prompt ? (prompt.documents ?? []) : [];
  const institution = "institution" in prompt ? prompt.institution : undefined;
  const connectionName = prompt.kind === "service_offer" ? prompt.connectionName : undefined;
  const service =
    "service" in prompt
      ? prompt.service
      : prompt.kind === "service_offer"
        ? prompt.serviceName
        : undefined;
  const action = "action" in prompt ? prompt.action : undefined;
  const consequence = "consequence" in prompt ? prompt.consequence : undefined;
  const summary =
    prompt.kind === "confirmation" || prompt.kind === "service_offer" ? prompt.summary : undefined;
  const serviceOffer = prompt.kind === "service_offer" ? prompt : null;

  return (
    <section
      className="review-card"
      data-testid="review-card"
      data-kind={prompt.kind}
      aria-label={copy.title}
    >
      <header className="review-card__header">
        <span className="review-card__icon" aria-hidden="true">
          {prompt.kind === "review_consent" ? (
            <ShieldCheck size={20} />
          ) : prompt.kind === "confirmation" ? (
            <Send size={20} />
          ) : (
            <FileCheck2 size={20} />
          )}
        </span>
        <div>
          <h3 className="review-card__title">{copy.title}</h3>
          <p className="review-card__subtitle">
            {[institution, service].filter(Boolean).join(" · ") || "Layanan instansi"}
          </p>
          {connectionName ? (
            <p className="review-card__connection text-xs text-muted-foreground">
              Koneksi: {connectionName}
            </p>
          ) : null}
        </div>
        {expiry ? (
          <span className="review-card__expiry" title="Batas masa berlaku review">
            <Clock3 size={14} aria-hidden="true" /> {expiry}
          </span>
        ) : null}
      </header>

      <p className="review-card__note">{summary ?? copy.note}</p>

      {action || consequence ? (
        <dl className="review-card__facts">
          {action ? (
            <>
              <dt>Tindakan</dt>
              <dd>{action}</dd>
            </>
          ) : null}
          {consequence ? (
            <>
              <dt>Akibat</dt>
              <dd>{consequence}</dd>
            </>
          ) : null}
        </dl>
      ) : null}

      {serviceOffer?.switchingFrom ? (
        <dl className="review-card__facts">
          <dt>Layanan saat ini</dt>
          <dd>{serviceOffer.switchingFrom}</dd>
        </dl>
      ) : null}

      {fields.length > 0 ? (
        <dl className="review-card__fields">
          {fields.map((field) => (
            <div key={field.fieldKey} className="review-card__field">
              <dt>{field.label}</dt>
              <dd>{field.value || "—"}</dd>
            </div>
          ))}
        </dl>
      ) : null}

      {attachments.length > 0 || documents.length > 0 ? (
        <div className="review-card__documents">
          <h4>Dokumen</h4>
          {attachments.length > 0 ? (
            <ul>
              {attachments.map((attachment) => (
                <li key={`${attachment.fieldKey}:${attachment.id}`}>
                  <FileCheck2 size={16} aria-hidden="true" />
                  <span>
                    <strong>{attachment.displayName}</strong>
                    <small>
                      {attachment.label ?? attachment.fieldKey}
                      {attachment.eligible ? "" : " · belum siap"}
                    </small>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <ul>
              {documents.map((document) => (
                <li key={document.fieldKey}>
                  <FileCheck2 size={16} aria-hidden="true" />
                  <span>
                    <strong>{document.label}</strong>
                    <small>{document.required ? "Wajib" : "Opsional"}</small>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      <footer className="review-card__actions">
        <button
          type="button"
          className="review-card__primary"
          disabled={disabled}
          onClick={() => {
            onDecision(true);
          }}
        >
          {prompt.kind === "review_consent"
            ? "Setujui dan lanjutkan"
            : prompt.kind === "service_offer"
              ? prompt.switchingFrom
                ? `Beralih ke ${prompt.serviceName}`
                : `Aktifkan ${prompt.serviceName}`
              : (action ?? "Kirim pengajuan")}
        </button>
        {prompt.kind === "review" && onEdit ? (
          <button
            type="button"
            className="review-card__secondary"
            disabled={disabled}
            onClick={onEdit}
          >
            <Pencil size={15} aria-hidden="true" /> Ubah isian
          </button>
        ) : null}
        <button
          type="button"
          className="review-card__danger"
          disabled={disabled}
          onClick={() => {
            onDecision(false);
          }}
        >
          Tolak
        </button>
        <button type="button" className="review-card__close" disabled={disabled} onClick={onCancel}>
          <X size={15} aria-hidden="true" /> Tutup
        </button>
      </footer>
    </section>
  );
}
