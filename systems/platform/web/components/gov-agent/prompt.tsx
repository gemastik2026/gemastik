"use client";

import { useState } from "react";
import type { PromptDescriptor } from "@/lib/gov-agent/contracts";

type PromptProps = {
  prompt: PromptDescriptor;
  onSubmitField: (key: string, value: string) => void;
  onSubmitText: (text: string) => void;
  onAcceptReview: () => void;
  onEditReview: (fieldKey: string) => void;
  onConfirm: (confirmationId: string, accepted: boolean) => void;
  onConsent: (consentId: string, accepted: boolean) => void;
};

export function Prompt({
  prompt,
  onSubmitField,
  onSubmitText,
  onAcceptReview,
  onEditReview,
  onConfirm,
  onConsent,
}: PromptProps) {
  const [fieldValue, setFieldValue] = useState("");

  switch (prompt.kind) {
    case "field":
      return (
        <div className="prompt prompt--field" data-testid="prompt-field">
          <label className="prompt__label" htmlFor={`field-${prompt.fieldKey}`}>
            {prompt.label}
            {prompt.required && <span className="prompt__required" aria-label="wajib"> *</span>}
          </label>
          <div className="prompt__input-row">
            <input
              id={`field-${prompt.fieldKey}`}
              className="prompt__input"
              type={prompt.fieldType === "textarea" ? "text" : prompt.fieldType || "text"}
              value={fieldValue}
              onChange={(e) => setFieldValue(e.target.value)}
              placeholder={`Masukkan ${prompt.label.toLowerCase()}`}
              aria-required={prompt.required}
              data-testid="field-input"
            />
            <button
              className="prompt__submit"
              type="button"
              disabled={prompt.required && !fieldValue.trim()}
              onClick={() => {
                onSubmitField(prompt.fieldKey, fieldValue);
                setFieldValue("");
              }}
              aria-label="Kirim"
            >
              Kirim
            </button>
          </div>
        </div>
      );

    case "review":
      return (
        <div className="prompt prompt--review" data-testid="prompt-review">
          <ul className="prompt__field-list">
            {prompt.fields.map((field) => (
              <li key={field.fieldKey} className="prompt__field-item">
                <span className="prompt__field-label">{field.label}:</span>
                <span className="prompt__field-value">{field.maskedValue}</span>
                <button
                  className="prompt__edit-button"
                  type="button"
                  onClick={() => onEditReview(field.fieldKey)}
                  aria-label={`Ubah ${field.label}`}
                >
                  Ubah
                </button>
              </li>
            ))}
          </ul>
          <div className="prompt__actions">
            <button
              className="prompt__accept"
              type="button"
              onClick={onAcceptReview}
              aria-label="Terima data"
            >
              Data Sudah Benar
            </button>
          </div>
        </div>
      );

    case "confirmation":
      return (
        <div className="prompt prompt--confirmation" data-testid="prompt-confirmation">
          <p className="prompt__summary">{prompt.summary}</p>
          <div className="prompt__actions">
            <button
              className="prompt__confirm"
              type="button"
              onClick={() => onConfirm(prompt.confirmationId, true)}
              aria-label="Konfirmasi"
            >
              Konfirmasi
            </button>
            <button
              className="prompt__cancel"
              type="button"
              onClick={() => onConfirm(prompt.confirmationId, false)}
              aria-label="Batalkan"
            >
              Batal
            </button>
          </div>
        </div>
      );

    case "consent":
      return (
        <div className="prompt prompt--consent" data-testid="prompt-consent">
          <p className="prompt__purpose">{prompt.purpose}</p>
          {prompt.fields.length > 0 && (
            <ul className="prompt__field-list">
              {prompt.fields.map((field) => (
                <li key={field} className="prompt__field-item">{field}</li>
              ))}
            </ul>
          )}
          <div className="prompt__actions">
            <button
              className="prompt__accept"
              type="button"
              onClick={() => onConsent(prompt.consentId, true)}
              aria-label="Setuju"
            >
              Setuju
            </button>
            <button
              className="prompt__decline"
              type="button"
              onClick={() => onConsent(prompt.consentId, false)}
              aria-label="Tolak"
            >
              Tolak
            </button>
          </div>
        </div>
      );

    case "handoff":
      return (
        <div className="prompt prompt--handoff" data-testid="prompt-handoff">
          <p className="prompt__reason">{prompt.reason}</p>
          <button
            className="prompt__proceed"
            type="button"
            onClick={() => onSubmitText("Lanjutkan")}
            aria-label="Lanjutkan"
          >
            Lanjutkan
          </button>
        </div>
      );

    default:
      return null;
  }
}
