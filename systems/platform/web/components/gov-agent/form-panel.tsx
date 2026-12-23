"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Clock3, Copy, FileText, Loader2, Trash2, UploadCloud, X } from "lucide-react";
import type { FormRuntime } from "./use-form-draft";
import { MCPAppFrame } from "./mcp-app-frame";
import { t } from "@/lib/i18n";

type FormPanelProps = {
  form: FormRuntime;
  conversationId: string;
  active?: boolean | undefined;
  onSaveAppField: (fieldKey: string, value: string) => Promise<boolean>;
  onAppContext: (text: string) => void;
  onShowChat: () => void;
  onAppUnavailable?: (() => void) | undefined;
};

function sizeLabel(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  return `${String(Math.max(1, Math.round(bytes / 1024)))} KiB`;
}

function SubmissionReceipt({
  ticketNumber,
  onClose,
}: {
  ticketNumber: string;
  onClose: () => void;
}) {
  const ticketRef = useRef<HTMLSpanElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function copyTicket() {
    try {
      await navigator.clipboard.writeText(ticketNumber);
      setFeedback("Nomor tiket disalin");
      setError(null);
    } catch {
      setFeedback(null);
      setError("Nomor tiket tidak dapat disalin otomatis. Pilih dan salin nomornya secara manual.");
      const selection = window.getSelection();
      if (selection && ticketRef.current) {
        const range = document.createRange();
        range.selectNodeContents(ticketRef.current);
        selection.removeAllRanges();
        selection.addRange(range);
      }
    }
  }

  return (
    <div className="form-receipt" role="presentation">
      <div
        ref={dialogRef}
        className="form-receipt__dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="form-receipt-title"
        aria-describedby="form-receipt-description"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onClose();
            return;
          }
          if (event.key !== "Tab") return;
          const focusable = Array.from(
            dialogRef.current?.querySelectorAll<HTMLElement>("button, [tabindex='0']") ?? [],
          );
          if (focusable.length === 0) return;
          const first = focusable[0];
          if (!first) throw new Error("Missing first");
          const last = focusable[focusable.length - 1];
          if (!last) throw new Error("Missing last");
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }}
      >
        <div className="form-receipt__heading">
          <Check size={20} aria-hidden="true" />
          <h3 id="form-receipt-title">{t("ui.pengiriman-berhasil.5578e2bd")}</h3>
        </div>
        <p id="form-receipt-description">{t("ui.permohonan-anda-sudah-diterima-d.ccdbd929")}</p>
        <p className="form-receipt__ticket">
          <span ref={ticketRef} className="form-receipt__number" tabIndex={0}>
            {ticketNumber}
          </span>
        </p>
        {feedback ? (
          <p className="form-receipt__feedback" role="status">
            {feedback}
          </p>
        ) : null}
        {error ? (
          <p className="form-receipt__error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="form-receipt__actions">
          <button type="button" className="form-panel__secondary" onClick={() => void copyTicket()}>
            <Copy size={15} aria-hidden="true" /> Salin nomor tiket
          </button>
          <button type="button" className="form-panel__primary" autoFocus onClick={onClose}>
            {t("ui.ok.9ce3bd42")}
          </button>
        </div>
        <button type="button" className="form-receipt__close" aria-label="Tutup" onClick={onClose}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

export function FormPanel({
  form,
  conversationId,
  active = true,
  onSaveAppField,
  onAppContext,
  onShowChat,
  onAppUnavailable,
}: FormPanelProps) {
  const view = form.view;
  const [appKey, setAppKey] = useState(0);
  const flushAppRef = useRef<(() => Promise<boolean>) | null>(null);
  const submittingRef = useRef(false);
  const [preparing, setPreparing] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const fileInputs = useRef<Record<string, HTMLInputElement | null>>({});
  const lastFocusRef = useRef<string | null>(null);

  useEffect(() => {
    if (!active) return;
    const id = lastFocusRef.current;
    if (id) {
      const element = document.getElementById(id);
      if (element instanceof HTMLElement) element.focus();
    }
  }, [active]);

  useEffect(() => {
    if (form.submitStatus !== "invalid") return;
    const firstKey = Object.keys(form.fieldErrors).find(
      (key) => requiredValue(form.fieldErrors[key]).length > 0,
    );
    if (!firstKey) return;
    const element =
      document.getElementById(`form-doc-button-${firstKey}`) ??
      document.getElementById(`form-doc-${firstKey}`);
    if (element instanceof HTMLElement) {
      element.scrollIntoView({ block: "center", behavior: "smooth" });
      element.focus({ preventScroll: true });
      lastFocusRef.current = element.id;
    }
  }, [form.fieldErrors, form.submitStatus]);

  useEffect(() => {
    if (form.receipt) lastFocusRef.current = null;
  }, [form.receipt]);

  if (form.status === "loading") {
    return (
      <section className="form-panel form-panel--state" aria-busy="true" aria-label="Formulir">
        <Loader2 className="form-panel__spinner" size={22} aria-hidden="true" />
        <p>{t("ui.menyiapkan-formulir.93da7020")}</p>
      </section>
    );
  }
  if (!view) {
    return (
      <section className="form-panel form-panel--state" aria-label="Formulir">
        <p>{t("ui.formulir-belum-tersedia-untuk-la.f86418f8")}</p>
        <button type="button" className="form-panel__link" onClick={onShowChat}>
          {t("ui.kembali-ke-chat.2bb62b89")}
        </button>
      </section>
    );
  }

  const fieldLabel = (fieldKey: string) =>
    view.definition.fields.find((field) => field.path === fieldKey)?.label ??
    view.definition.documents.find((document) => document.fieldKey === fieldKey)?.label ??
    fieldKey;
  const uploading = form.uploads.some(
    (upload) =>
      upload.status === "pending" ||
      upload.status === "uploading" ||
      upload.status === "finalizing",
  );

  return (
    <section className="form-panel" aria-labelledby="form-panel-title" data-testid="form-panel">
      <header className="form-panel__header">
        <h3 id="form-panel-title">{view.definition.serviceName}</h3>
      </header>

      {form.saveError ? (
        <div className="form-panel__alert" role="alert">
          <p>{form.saveError}</p>
          <button type="button" className="form-panel__link" onClick={() => void form.retrySave()}>
            {t("ui.coba-lagi.3a4d28a1")}
          </button>
        </div>
      ) : null}

      {form.conflict ? (
        <div className="form-panel__conflict" role="alert">
          <p>
            <strong>{fieldLabel(form.conflict.fieldKey)}</strong> juga diubah di tab lain. Pilih
            nilai yang ingin dipakai.
          </p>
          <p className="form-panel__muted">
            {t("ui.tab-lain.026d7873")}
            {form.conflict.serverValue || "kosong"}
          </p>
          <div className="form-panel__row">
            <button
              type="button"
              className="form-panel__primary"
              onClick={() => void form.resolveConflict("local")}
            >
              {t("ui.simpan-versi-saya.267e91ae")}
            </button>
            <button
              type="button"
              className="form-panel__secondary"
              onClick={() => void form.resolveConflict("server")}
            >
              {t("ui.gunakan-versi-tab-lain.da088ce0")}
            </button>
          </div>
        </div>
      ) : null}

      {view.definition.uiResource && view.switches.mcpApps ? (
        <MCPAppFrame
          key={appKey}
          conversationId={conversationId}
          view={view}
          values={form.values}
          fieldErrors={form.fieldErrors}
          flushRef={flushAppRef}
          onSaveField={onSaveAppField}
          onModelContext={onAppContext}
          onFallback={() => {
            (onAppUnavailable ?? onShowChat)();
          }}
          onRetry={() => {
            setAppKey((previous) => previous + 1);
          }}
        />
      ) : null}
      {view.definition.groups.map((group) => {
        const documents = view.definition.documents.filter(
          (document) => document.group === group.id,
        );
        if (documents.length === 0) return null;
        return (
          <fieldset className="form-group" key={group.id}>
            <legend>{group.label}</legend>
            {group.description ? <p className="form-group__hint">{group.description}</p> : null}
            {documents.map((document) => {
              const stored = view.documents[document.fieldKey];
              const upload = form.uploads
                .filter((entry) => entry.fieldKey === document.fieldKey)
                .at(-1);
              const errors = form.fieldErrors[document.fieldKey] ?? [];
              const accept =
                document.formats.length > 0
                  ? document.formats
                      .map((format) => (format === "jpeg" ? "image/jpeg" : `.${format}`))
                      .join(",")
                  : undefined;
              return (
                <div className="form-document" key={document.fieldKey}>
                  <div className="form-field__label-row">
                    <label htmlFor={`form-doc-${document.fieldKey}`}>
                      {document.label}
                      {document.required ? <span aria-hidden="true"> *</span> : null}
                    </label>
                    <span className="form-field__privacy">
                      {document.formats.join("/").toUpperCase()} · maks{" "}
                      {sizeLabel(document.maxBytes)}
                    </span>
                  </div>
                  {document.hint ? <p className="form-field__hint">{document.hint}</p> : null}
                  <input
                    ref={(element) => {
                      fileInputs.current[document.fieldKey] = element;
                    }}
                    id={`form-doc-${document.fieldKey}`}
                    className="form-document__input"
                    type="file"
                    accept={accept}
                    onFocus={() => {
                      lastFocusRef.current = `form-doc-${document.fieldKey}`;
                    }}
                    aria-describedby={
                      errors.length > 0 ? `error-doc-${document.fieldKey}` : undefined
                    }
                    aria-invalid={errors.length > 0}
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      event.target.value = "";
                      if (file) void form.uploadDocument(document.fieldKey, file);
                    }}
                  />
                  {stored ? (
                    <div className="form-document__chip">
                      <FileText size={16} aria-hidden="true" />
                      <span>
                        <strong>{stored.displayName}</strong>
                        <small>{sizeLabel(stored.byteSize)}</small>
                      </span>
                      <button
                        type="button"
                        aria-label={`Hapus ${document.label}`}
                        onClick={() => void form.removeDocument(document.fieldKey)}
                      >
                        <Trash2 size={15} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        id={`form-doc-button-${document.fieldKey}`}
                        aria-label={`Ganti ${document.label}`}
                        data-invalid={errors.length > 0}
                        onClick={() => fileInputs.current[document.fieldKey]?.click()}
                      >
                        <UploadCloud size={15} aria-hidden="true" />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      id={`form-doc-button-${document.fieldKey}`}
                      className="form-document__drop"
                      data-invalid={errors.length > 0}
                      onClick={() => fileInputs.current[document.fieldKey]?.click()}
                    >
                      <UploadCloud size={18} aria-hidden="true" /> Pilih berkas
                    </button>
                  )}
                  {upload && upload.status !== "ready" ? (
                    <div className="form-document__progress" role="status">
                      <progress value={upload.progress} max={100} />
                      <span>
                        {upload.status === "failed"
                          ? (upload.error ?? "Unggahan gagal")
                          : upload.status === "finalizing"
                            ? "Memeriksa berkas…"
                            : `${String(upload.progress)}%`}
                      </span>
                      {upload.status === "failed" ? (
                        <button
                          type="button"
                          className="form-panel__link"
                          onClick={() => void form.retryUpload(upload.clientId)}
                        >
                          {t("ui.coba-lagi.3a4d28a1")}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="form-panel__link"
                          onClick={() => {
                            form.cancelUpload(upload.clientId);
                          }}
                        >
                          {t("ui.batal.1433539c")}
                        </button>
                      )}
                    </div>
                  ) : null}
                  {errors.length > 0 ? (
                    <p className="form-field__error" id={`error-doc-${document.fieldKey}`}>
                      {errors.join(" ")}
                    </p>
                  ) : null}
                </div>
              );
            })}
          </fieldset>
        );
      })}

      <section className="form-panel__review" aria-label="Kirim pengajuan">
        <p className="form-panel__muted">{t("ui.dengan-menekan-kirim-anda-mengir.9b16c76b")}</p>
        {form.submitMessage ? (
          <p className="form-panel__alert" role="alert">
            {form.submitMessage}
          </p>
        ) : null}
        {submitError ? (
          <p className="form-panel__alert" role="alert">
            {submitError}
          </p>
        ) : null}
        <button
          type="button"
          className="form-panel__primary form-panel__review-button"
          disabled={
            preparing ||
            form.submitStatus === "checking" ||
            uploading ||
            view.status === "submitted"
          }
          onClick={() => {
            void (async () => {
              if (submittingRef.current) return;
              submittingRef.current = true;
              setPreparing(true);
              setSubmitError(null);
              try {
                const flush = flushAppRef.current;
                if (!view.frozen && (!flush || !(await flush()))) {
                  setSubmitError("Isian belum tersimpan. Coba kirim lagi.");
                  return;
                }

                if (!view.frozen) await form.refresh();
                await form.submit(view.draftId);
              } finally {
                submittingRef.current = false;
                setPreparing(false);
              }
            })();
          }}
        >
          {form.submitStatus === "checking" ? (
            <>
              <Loader2 size={16} className="form-panel__spinner" aria-hidden="true" /> Memeriksa…
            </>
          ) : (
            <>
              <Clock3 size={16} aria-hidden="true" /> {view.frozen ? "Periksa status" : "Kirim"}
            </>
          )}
        </button>
      </section>

      {form.receipt ? (
        <SubmissionReceipt
          ticketNumber={form.receipt.ticketNumber}
          onClose={() => {
            form.dismissReceipt();
            void form.nextDraft();
          }}
        />
      ) : null}
    </section>
  );
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
