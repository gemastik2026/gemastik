import { useEffect, useRef, useState } from "react";
import type { ApplicationDetail } from "../api";

type Props = {
  application: ApplicationDetail;
  open: boolean;
  onClose: () => void;
  onSubmit: (status: "under_review" | "approved" | "rejected", reason: string) => Promise<void>;
  busy: boolean;
  error: string;
};

export default function DecisionDialog({
  application,
  open,
  onClose,
  onSubmit,
  busy,
  error,
}: Props) {
  const [status, setStatus] = useState<"under_review" | "approved" | "rejected">(
    application.status === "submitted" ? "under_review" : "approved",
  );
  const [reason, setReason] = useState("");
  const [validationError, setValidationError] = useState("");
  const firstField = useRef<HTMLTextAreaElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!open) return;
    trigger.current = document.activeElement as HTMLElement;
    firstField.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      trigger.current?.focus();
    };
  }, [onClose, open]);
  if (!open) return null;
  async function submit() {
    if (reason.trim().length < 3) {
      setValidationError("Alasan wajib diisi minimal 3 karakter.");
      return;
    }
    setValidationError("");
    await onSubmit(status, reason.trim());
  }
  return (
    <div className="dialog-backdrop">
      <div
        className="decision-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="decision-title"
      >
        <div className="dialog-header">
          <div>
            <span className="eyebrow">CATAT KEPUTUSAN</span>
            <h2 id="decision-title">Perbarui status pengajuan</h2>
          </div>
          <button className="icon-button" onClick={onClose} aria-label="Tutup dialog">
            ×
          </button>
        </div>
        <p className="dialog-ticket">{application.ticket_number}</p>
        <label htmlFor="decision-status">
          Status berikutnya
          <select
            id="decision-status"
            value={status}
            onChange={(event) => {
              setStatus(event.target.value as typeof status);
            }}
          >
            <option value="under_review">Sedang ditinjau</option>
            <option value="approved">Disetujui</option>
            <option value="rejected">Ditolak</option>
          </select>
        </label>
        <label htmlFor="decision-reason">
          Alasan keputusan
          <textarea
            id="decision-reason"
            ref={firstField}
            value={reason}
            onChange={(event) => {
              setReason(event.target.value);
            }}
            aria-describedby="decision-error"
          />
        </label>
        {(validationError || error) && (
          <p className="field-error" id="decision-error" role="alert">
            {validationError || error}
          </p>
        )}
        <div className="dialog-actions">
          <button className="button secondary" onClick={onClose} disabled={busy}>
            Batal
          </button>
          <button className="button primary" onClick={() => void submit()} disabled={busy}>
            {busy ? "Menyimpan…" : "Simpan keputusan"}
          </button>
        </div>
      </div>
    </div>
  );
}
