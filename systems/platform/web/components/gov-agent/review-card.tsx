"use client";
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock3,
  FileCheck2,
  Pencil,
  Send,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type {
  PromptDescriptor,
  ServiceOfferMessage,
  ServiceOfferState,
} from "@/lib/gov-agent/contracts";
import { t } from "@/lib/i18n";
import { renderElement } from "@/lib/render-element";
type ReviewPrompt = Extract<
  PromptDescriptor,
  {
    kind: "review" | "review_consent" | "confirmation" | "service_offer";
  }
>;
type ServiceOfferActivity = "processing" | "checking" | "check_failed";
type ReviewCardProps = {
  prompt: ReviewPrompt;
  disabled?: boolean | undefined;
  onDecision: (accepted: boolean) => void;
  onCancel: () => void;
  onEdit?: (() => void) | undefined;
};
type ServiceOfferCardProps = {
  offer: ServiceOfferMessage;
  prompt?:
    | Extract<
        PromptDescriptor,
        {
          kind: "service_offer";
        }
      >
    | null
    | undefined;
  activity?: ServiceOfferActivity | null | undefined;
  disabled?: boolean | undefined;
  onDecision: (accepted: boolean) => void;
  onCheckAgain?: (() => void) | undefined;
  onReload?: (() => void) | undefined;
};
const JAKARTA_TZ = "Asia/Jakarta";
function validDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
type ResolvedOfferVisual = {
  state: ServiceOfferState | "processing" | "checking" | "check_failed";
  text: string;
  tone:
    | "pending"
    | "processing"
    | "accepted"
    | "rejected"
    | "expired"
    | "neutral"
    | "warning"
    | "danger";
};
function resolveOfferVisual(
  offer: ServiceOfferMessage,
  activity: ServiceOfferActivity | null,
  expiredNow: boolean,
): ResolvedOfferVisual {
  if (activity === "processing") {
    return {
      state: "processing",
      text: "Memproses keputusan…",
      tone: "processing",
    };
  }
  if (activity === "checking" || activity === "check_failed") {
    return {
      state: activity,
      text: "Memeriksa status tawaran…",
      tone: "processing",
    };
  }
  if (offer.state === "pending" && expiredNow) {
    return {
      state: "expired",
      text: "Tawaran kedaluwarsa",
      tone: "expired",
    };
  }
  switch (offer.state) {
    case "accepted":
      return {
        state: "accepted",
        text: "Anda menyetujui layanan ini",
        tone: "accepted",
      };
    case "rejected":
      return {
        state: "rejected",
        text: "Anda menolak layanan ini",
        tone: "rejected",
      };
    case "expired":
      return {
        state: "expired",
        text: "Tawaran kedaluwarsa",
        tone: "expired",
      };
    case "superseded":
      return {
        state: "superseded",
        text: "Tawaran ini sudah tidak berlaku",
        tone: "neutral",
      };
    case "unavailable":
      return offer.activationFailed
        ? {
            state: "unavailable",
            text: "Aktivasi gagal",
            tone: "danger",
          }
        : {
            state: "unavailable",
            text: "Layanan tidak tersedia",
            tone: "warning",
          };
    case "pending":
      return {
        state: "pending",
        text: "Menunggu keputusan Anda",
        tone: "pending",
      };
  }
}
function OfferIcon({ visual }: { visual: ResolvedOfferVisual }) {
  if (visual.state === "accepted") return <CheckCircle2 size={20} />;
  if (visual.state === "rejected") return <XCircle size={20} />;
  if (visual.state === "expired") return <Clock3 size={20} />;
  if (visual.state === "superseded") return <Ban size={20} />;
  if (visual.state === "unavailable") return <AlertTriangle size={20} />;
  if (visual.state === "processing") return <Clock3 size={20} />;
  return <FileCheck2 size={20} />;
}
export function ServiceOfferCard({
  offer,
  prompt = null,
  activity = null,
  disabled = false,
  onDecision,
  onCheckAgain,
  onReload,
}: ServiceOfferCardProps) {
  const [detailOpen, setDetailOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [localPendingSignature, setLocalPendingSignature] = useState<string | null>(null);
  const detailId = useId();
  const cardRef = useRef<HTMLElement>(null);
  const actionFocusRef = useRef(false);
  const previousActionableRef = useRef(true);
  const expiry = validDate(offer.expiresAt);
  const expiredNow = offer.state === "pending" && expiry !== null && expiry.getTime() <= now;
  const decisionSignature = `${offer.id}:${offer.state}:${activity ?? ""}:${disabled ? "1" : "0"}`;
  const localPending = localPendingSignature === decisionSignature;
  const visual = resolveOfferVisual(offer, activity, expiredNow);
  const promptMatches = prompt?.kind === "service_offer" && prompt.offerId === offer.id;
  const processing = activity === "processing";
  const canDecide =
    offer.state === "pending" &&
    !expiredNow &&
    !activity &&
    !disabled &&
    !localPending &&
    promptMatches &&
    Boolean(prompt);
  const showButtons =
    offer.state === "pending" && !expiredNow && !activity && promptMatches && Boolean(prompt)
      ? true
      : processing && offer.state === "pending";
  useEffect(() => {
    if (offer.state !== "pending" || !expiry) return;
    const remaining = expiry.getTime() - Date.now();
    if (remaining <= 0 || remaining > 2147483647) return;
    const timer = window.setTimeout(() => {
      setNow(Date.now());
    }, remaining + 25);
    return () => {
      window.clearTimeout(timer);
    };
  }, [offer.state, expiry]);
  useEffect(() => {
    const wasActionable = previousActionableRef.current;
    const isActionableNow = showButtons;
    if (wasActionable && !isActionableNow && actionFocusRef.current) {
      const active = document.activeElement;
      if (!cardRef.current?.contains(active)) {
        cardRef.current?.focus();
      }
      actionFocusRef.current = false;
    }
    previousActionableRef.current = isActionableNow;
  }, [showButtons]);
  const primaryLabel = offer.switchingFrom
    ? `Beralih ke ${offer.serviceName}`
    : `Aktifkan ${offer.serviceName}`;
  const detailAvailable =
    Boolean(offer.summary) ||
    Boolean(offer.connectionName) ||
    Boolean(offer.switchingFrom) ||
    Boolean(offer.institution);
  return (
    <section
      ref={cardRef}
      tabIndex={-1}
      className="review-card service-offer-card"
      data-testid="review-card"
      data-kind="service_offer"
      data-offer-id={offer.id}
      data-state={visual.state}
      data-tone={visual.tone}
      aria-label={`Tawaran layanan ${offer.serviceName}`}
    >
      <header className="review-card__header">
        <span
          className={`review-card__icon service-offer-card__icon service-offer-card__icon--${visual.tone}`}
          aria-hidden="true"
        >
          <OfferIcon visual={visual} />
        </span>
        <div className="service-offer-card__heading">
          <h3 className="review-card__title">{offer.serviceName}</h3>
          <p className="review-card__subtitle">{offer.institution}</p>
        </div>
      </header>

      <div
        className={`service-offer-card__status service-offer-card__status--${visual.tone}`}
        role="status"
        aria-live="polite"
      >
        <span className="service-offer-card__status-text">
          {visual.state === "accepted" ? (
            <CheckCircle2 size={16} aria-hidden="true" />
          ) : visual.state === "rejected" ? (
            <XCircle size={16} aria-hidden="true" />
          ) : visual.state === "unavailable" ? (
            <AlertTriangle size={16} aria-hidden="true" />
          ) : null}
          {visual.text}
        </span>
      </div>

      {activity === "check_failed" && (onCheckAgain || onReload) ? (
        <div className="service-offer-card__check">
          <button
            type="button"
            className="review-card__secondary"
            onClick={onCheckAgain ?? onReload}
          >
            {t("ui.periksa-lagi.46640015")}
          </button>
        </div>
      ) : null}

      {offer.state === "pending" && !activity ? (
        <div className="service-offer-card__pending-copy">
          {offer.connectionName ? (
            <p className="review-card__connection text-xs text-muted-foreground">
              {t("ui.koneksi.e05d28e5")}
              {offer.connectionName}
            </p>
          ) : null}
          {offer.summary ? <p className="review-card__note">{offer.summary}</p> : null}
          {offer.switchingFrom ? (
            <dl className="review-card__facts">
              <dt>{t("ui.layanan-saat-ini.18216ac0")}</dt>
              <dd>{offer.switchingFrom}</dd>
            </dl>
          ) : null}
          <p className="service-offer-card__notice">
            {t("ui.aktivasi-layanan-hanya-membuka-a.69d8845c")}
          </p>
        </div>
      ) : null}

      {detailAvailable ? (
        <div className="service-offer-card__detail">
          <button
            type="button"
            className="service-offer-card__detail-toggle"
            aria-expanded={detailOpen}
            aria-controls={detailId}
            onClick={() => {
              setDetailOpen((open) => !open);
            }}
          >
            {t("ui.lihat-detail.2557d2ec")}
            {detailOpen ? (
              <ChevronUp size={16} aria-hidden="true" />
            ) : (
              <ChevronDown size={16} aria-hidden="true" />
            )}
          </button>
          {detailOpen ? (
            <div id={detailId} className="service-offer-card__detail-body">
              <dl className="review-card__facts">
                <dt>{t("ui.layanan.64aceffd")}</dt>
                <dd>{offer.serviceName}</dd>
                <dt>{t("ui.instansi.5bc3fcaa")}</dt>
                <dd>{offer.institution}</dd>
                {offer.connectionName ? (
                  <>
                    <dt>{t("ui.koneksi.96759a2f")}</dt>
                    <dd>{offer.connectionName}</dd>
                  </>
                ) : null}
                {offer.switchingFrom ? (
                  <>
                    <dt>{t("ui.menggantikan.b165729c")}</dt>
                    <dd>{offer.switchingFrom}</dd>
                  </>
                ) : null}
                {offer.summary ? (
                  <>
                    <dt>{t("ui.ringkasan.d28feba1")}</dt>
                    <dd>{offer.summary}</dd>
                  </>
                ) : null}
              </dl>
            </div>
          ) : null}
        </div>
      ) : null}

      {showButtons ? (
        <footer
          className="review-card__actions"
          onFocusCapture={() => {
            actionFocusRef.current = true;
          }}
        >
          <button
            type="button"
            className="review-card__primary"
            disabled={!canDecide || processing}
            onClick={() => {
              if (!canDecide) return;
              setLocalPendingSignature(decisionSignature);
              onDecision(true);
            }}
          >
            {primaryLabel}
          </button>
          <button
            type="button"
            className="review-card__danger"
            disabled={!canDecide || processing}
            onClick={() => {
              if (!canDecide) return;
              setLocalPendingSignature(decisionSignature);
              onDecision(false);
            }}
          >
            {t("ui.tolak.e2f73daf")}
          </button>
        </footer>
      ) : null}
    </section>
  );
}
function kindCopy(kind: ReviewPrompt["kind"]): {
  title: string;
  note: string;
} {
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
function ReviewCardImpl({ prompt, disabled, onDecision, onCancel, onEdit }: ReviewCardProps) {
  const [pendingDecision, setPendingDecision] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const wasDisabledRef = useRef(disabled);
  useEffect(() => {
    if (wasDisabledRef.current && !disabled) setPendingDecision(false);
    wasDisabledRef.current = disabled;
  }, [disabled]);
  useEffect(() => {
    if (prompt.kind === "service_offer" || !prompt.expiresAt) return;
    const expiry = new Date(prompt.expiresAt).getTime();
    if (Number.isNaN(expiry)) return;
    const remaining = expiry - Date.now();
    if (remaining > 0 && remaining <= 2_147_483_647) {
      const timer = window.setTimeout(() => {
        setNow(Date.now());
      }, remaining + 25);
      return () => {
        window.clearTimeout(timer);
      };
    }
    return undefined;
  }, [prompt]);
  const expired =
    prompt.kind !== "service_offer" &&
    Boolean(prompt.expiresAt) &&
    new Date(String(prompt.expiresAt)).getTime() <= now;
  const actionDisabled = disabled || pendingDecision || expired;
  if (prompt.kind === "service_offer") {
    const offer: ServiceOfferMessage = {
      kind: "service_offer",
      id: prompt.offerId,
      role: "assistant",
      serviceId: prompt.serviceId,
      serviceName: prompt.serviceName,
      connectionName: prompt.connectionName ?? null,
      institution: prompt.institution,
      summary: prompt.summary,
      switchingFrom: prompt.switchingFrom ?? null,
      state: "pending",
      createdAt: prompt.createdAt ?? "",
      expiresAt: prompt.expiresAt ?? "",
      decidedAt: null,
      activationFailed: false,
    };
    return (
      <ServiceOfferCard
        offer={offer}
        prompt={prompt}
        disabled={disabled}
        onDecision={(accepted) => {
          if (!disabled) onDecision(accepted);
        }}
      />
    );
  }
  const copy = kindCopy(prompt.kind);
  const expiry = formatExpiry(prompt.expiresAt);
  const fields = "fields" in prompt ? prompt.fields : [];
  const attachments = "attachments" in prompt ? (prompt.attachments ?? []) : [];
  const documents = "documents" in prompt ? (prompt.documents ?? []) : [];
  const institution = "institution" in prompt ? prompt.institution : undefined;
  const service = "service" in prompt ? prompt.service : undefined;
  const action = "action" in prompt ? prompt.action : undefined;
  const consequence = "consequence" in prompt ? prompt.consequence : undefined;
  const summary = prompt.kind === "confirmation" ? prompt.summary : undefined;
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
        </div>
        {expiry ? (
          <span className="review-card__expiry" title="Batas masa berlaku review">
            <Clock3 size={14} aria-hidden="true" /> {expiry}
          </span>
        ) : null}
      </header>
      {expired ? (
        <p className="review-card__expired" role="status">
          Tinjauan ini sudah kedaluwarsa. Muat ulang percakapan untuk melihat keputusan terbaru.
        </p>
      ) : null}

      <p className="review-card__note">{summary ?? copy.note}</p>

      {action || consequence ? (
        <dl className="review-card__facts">
          {action ? (
            <>
              <dt>{t("ui.tindakan.4c20e744")}</dt>
              <dd>{action}</dd>
            </>
          ) : null}
          {consequence ? (
            <>
              <dt>{t("ui.akibat.4646e89f")}</dt>
              <dd>{consequence}</dd>
            </>
          ) : null}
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
          <h4>{t("ui.dokumen.a809e950")}</h4>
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
          disabled={actionDisabled}
          onClick={() => {
            if (actionDisabled) return;
            setPendingDecision(true);
            onDecision(true);
          }}
        >
          {prompt.kind === "review_consent" ? "Setujui dan lanjutkan" : "Setujui dan kirim"}
        </button>
        {prompt.kind === "review" && onEdit ? (
          <button
            type="button"
            className="review-card__secondary"
            disabled={actionDisabled}
            onClick={onEdit}
          >
            <Pencil size={15} aria-hidden="true" /> Ubah isian
          </button>
        ) : null}
        <button
          type="button"
          className="review-card__danger"
          disabled={actionDisabled}
          onClick={() => {
            if (actionDisabled) return;
            setPendingDecision(true);
            onDecision(false);
          }}
        >
          {t("ui.tolak.e2f73daf")}
        </button>
        <button
          type="button"
          className="review-card__close"
          disabled={disabled || pendingDecision}
          onClick={onCancel}
        >
          Tutup tinjauan
        </button>
      </footer>
    </section>
  );
}
function formatExpiry(value: string | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
    day: "numeric",
    month: "short",
    timeZone: JAKARTA_TZ,
  }).format(date);
}
export function ReviewCard(props: ReviewCardProps) {
  return renderElement(ReviewCardImpl, { ...props });
}
