"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  createUploadIntent,
  deleteAttachment,
  finalizeUpload,
  uploadFile,
} from "./attachment-client";
import { consentFormDocument, getForm, openForm, patchForm, submitForm } from "./form-client";
import type { FormConflict, FormDraftView, FormUploadState } from "./form-types";

type FormRuntimeState = {
  status: "idle" | "loading" | "ready" | "unavailable" | "error";
  view: FormDraftView | null;
  values: Record<string, string>;
  saveStatus: "idle" | "saving" | "saved" | "error";
  saveError: string | null;
  conflict: FormConflict | null;
  uploads: FormUploadState[];
  fieldErrors: Record<string, string[]>;
  submitStatus: "idle" | "checking" | "invalid";
  submitMessage: string | null;
  receipt: { ticketNumber: string } | null;
};

const INITIAL_STATE: FormRuntimeState = {
  status: "idle",
  view: null,
  values: {},
  saveStatus: "idle",
  saveError: null,
  conflict: null,
  uploads: [],
  fieldErrors: {},
  submitStatus: "idle",
  submitMessage: null,
  receipt: null,
};

function toStrings(values: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => {
      if (value === null || value === undefined) return [key, ""];
      if (typeof value === "string") return [key, value];
      if (typeof value === "number" || typeof value === "boolean") return [key, String(value)];
      return [key, JSON.stringify(value)];
    }),
  );
}

function sameValue(left: string | undefined, right: string | undefined): boolean {
  return (left ?? "") === (right ?? "");
}

function formatErrorCode(code: string): string {
  const labels: Record<string, string> = {
    FORM_DRAFT_REVISION_CONFLICT: "Isian berubah di tab lain. Muat ulang lalu coba lagi.",
    FORM_DRAFT_FROZEN: "Pengajuan sedang dikirim sehingga isian dibekukan.",
    FORM_DRAFT_CLOSED: "Sesi formulir sudah ditutup. Buka kembali formulir layanan.",
    FORM_DOCUMENT_NOT_READY: "Dokumen belum siap. Ganti atau coba unggah lagi.",
    FORM_FIELD_INVALID: "Nilai kolom tidak sesuai.",
    NETWORK_ERROR: "Koneksi terputus. Perubahan Anda masih tersimpan di perangkat ini.",
  };
  return labels[code] ?? "Penyimpanan gagal. Coba lagi.";
}

export type FormRuntime = FormRuntimeState & {
  open: () => Promise<void>;
  refresh: () => Promise<void>;
  reset: () => void;
  setField: (fieldKey: string, value: string) => void;
  flush: () => Promise<boolean>;
  retrySave: () => Promise<void>;
  resolveConflict: (choice: "server" | "local") => Promise<void>;
  uploadDocument: (fieldKey: string, file: File) => Promise<void>;
  cancelUpload: (clientId: string) => void;
  retryUpload: (clientId: string) => Promise<void>;
  removeDocument: (fieldKey: string) => Promise<void>;
  consentDocument: (fieldKey: string) => Promise<boolean>;
  submit: (expectedDraftId?: string) => Promise<void>;
  nextDraft: () => Promise<void>;
  dismissReceipt: () => void;
};

export function useFormDraft(input: {
  getConversationId: () => string | null;
  onSubmitted?: (() => void) | undefined;
}): FormRuntime {
  const [state, setState] = useState<FormRuntimeState>(INITIAL_STATE);
  const stateRef = useRef(state);
  const viewRef = useRef<FormDraftView | null>(null);
  const valuesRef = useRef<Record<string, string>>({});
  const serverValuesRef = useRef<Record<string, string>>({});
  const pendingRef = useRef<Map<string, string>>(new Map());
  const savingRef = useRef(false);
  const savePromiseRef = useRef<Promise<boolean> | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openingRef = useRef(false);
  const generationRef = useRef(0);
  const uploadTokensRef = useRef<Map<string, string>>(new Map());

  const update = useCallback((next: Partial<FormRuntimeState>) => {
    setState((previous) => {
      const merged = { ...previous, ...next };
      stateRef.current = merged;
      return merged;
    });
  }, []);

  const applyView = useCallback((view: FormDraftView) => {
    const serverValues = toStrings(view.values);
    viewRef.current = view;
    serverValuesRef.current = serverValues;
    const local = { ...serverValues };
    for (const [fieldKey, value] of pendingRef.current) local[fieldKey] = value;
    valuesRef.current = local;
    setState((previous) => {
      const merged: FormRuntimeState = {
        ...previous,
        status: "ready",
        view,
        values: local,
        submitStatus: "idle",
        submitMessage: null,
        receipt: view.status === "active" ? null : previous.receipt,
      };
      stateRef.current = merged;
      return merged;
    });
  }, []);

  const refresh = useCallback(async () => {
    const conversationId = input.getConversationId();
    const view = viewRef.current;

    if (!conversationId || !view || savingRef.current || view.status === "submitted") return;
    const generation = generationRef.current;
    const result = await getForm(conversationId, view.draftId);
    if (
      generationRef.current !== generation ||
      savePromiseRef.current !== null ||
      input.getConversationId() !== conversationId ||
      viewRef.current?.draftId !== view.draftId
    ) {
      return;
    }
    if (result.ok) {
      if (result.data.revision >= viewRef.current.revision) applyView(result.data);
      return;
    }
    if (result.status === 404 || result.status === 409) {
      viewRef.current = null;
      update({ status: "unavailable", view: null });
    }
  }, [applyView, input, update]);

  const open = useCallback(async () => {
    if (openingRef.current) return;
    const conversationId = input.getConversationId();
    if (!conversationId) return;
    if (viewRef.current) {
      await refresh();
      return;
    }
    openingRef.current = true;
    const generation = generationRef.current;
    update({ status: "loading" });
    try {
      const result = await openForm(conversationId);
      if (generationRef.current !== generation) return;
      if (result.ok) {
        applyView(result.data);
      } else {
        viewRef.current = null;
        update({
          status: result.status === 404 ? "unavailable" : "error",
          view: null,
        });
      }
    } catch {
      if (generationRef.current === generation) update({ status: "error" });
    } finally {
      if (generationRef.current === generation) openingRef.current = false;
    }
  }, [applyView, input, refresh, update]);

  const reset = useCallback(() => {
    generationRef.current += 1;
    openingRef.current = false;
    savingRef.current = false;
    savePromiseRef.current = null;
    if (timerRef.current) clearTimeout(timerRef.current);
    pendingRef.current.clear();
    viewRef.current = null;
    valuesRef.current = {};
    serverValuesRef.current = {};
    uploadTokensRef.current.clear();
    stateRef.current = INITIAL_STATE;
    setState(INITIAL_STATE);
  }, []);

  const flush = useCallback(async (): Promise<boolean> => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (savingRef.current) {
      return savePromiseRef.current ?? false;
    }
    if (pendingRef.current.size === 0) return true;
    savingRef.current = true;
    const generation = generationRef.current;
    const promise = (async () => {
      let ok = true;
      let attempts = 0;
      try {
        while (pendingRef.current.size > 0 && attempts < 3) {
          attempts += 1;
          const conversationId = input.getConversationId();
          const view = viewRef.current;
          if (!conversationId || !view) {
            ok = false;
            break;
          }
          const changes = [...pendingRef.current.entries()].map(([fieldKey, value]) => ({
            fieldKey,
            value,
          }));
          pendingRef.current.clear();
          const previousServer = serverValuesRef.current;
          update({ saveStatus: "saving", saveError: null });
          let result: Awaited<ReturnType<typeof patchForm>>;
          try {
            result = await patchForm({
              conversationId,
              draftId: view.draftId,
              baseRevision: view.revision,
              changeId: crypto.randomUUID(),
              changes,
              documents: [],
            });
          } catch {
            if (generationRef.current !== generation) return false;
            for (const change of changes) {
              if (!pendingRef.current.has(change.fieldKey)) {
                pendingRef.current.set(change.fieldKey, change.value);
              }
            }
            update({ saveStatus: "error", saveError: formatErrorCode("NETWORK_ERROR") });
            ok = false;
            break;
          }
          if (generationRef.current !== generation) return false;
          if (result.ok) {
            applyView(result.data);
            update({ saveStatus: "saved", saveError: null, conflict: null });
            continue;
          }
          if (result.status === 409 && result.code === "FORM_DRAFT_REVISION_CONFLICT") {
            const latest = await getForm(conversationId, view.draftId);
            if (generationRef.current !== generation) return false;
            if (!latest.ok) {
              for (const change of changes) {
                if (!pendingRef.current.has(change.fieldKey)) {
                  pendingRef.current.set(change.fieldKey, change.value);
                }
              }
              update({ saveStatus: "error", saveError: formatErrorCode(result.code) });
              ok = false;
              break;
            }
            const serverValues = toStrings(latest.data.values);
            viewRef.current = latest.data;
            serverValuesRef.current = serverValues;
            const retry = new Map<string, string>();
            let conflict: FormConflict | null = null;
            for (const change of changes) {
              const localValue = pendingRef.current.get(change.fieldKey) ?? change.value;
              if (sameValue(serverValues[change.fieldKey], previousServer[change.fieldKey])) {
                retry.set(change.fieldKey, localValue);
              } else if (!sameValue(localValue, serverValues[change.fieldKey])) {
                conflict = {
                  fieldKey: change.fieldKey,
                  localValue,
                  serverValue: serverValues[change.fieldKey] ?? "",
                };
              }
            }
            for (const [fieldKey, value] of pendingRef.current) {
              if (!changes.some((change) => change.fieldKey === fieldKey))
                retry.set(fieldKey, value);
            }
            const local = { ...serverValues };
            for (const [fieldKey, value] of retry) local[fieldKey] = value;
            if (conflict) local[conflict.fieldKey] = conflict.localValue;
            pendingRef.current = retry;
            valuesRef.current = local;
            update({ view: latest.data, values: local, conflict });
            if (conflict) {
              update({ saveStatus: "error", saveError: null });
              ok = false;
              break;
            }
            continue;
          }
          for (const change of changes) {
            if (!pendingRef.current.has(change.fieldKey)) {
              pendingRef.current.set(change.fieldKey, change.value);
            }
          }
          const fieldKey =
            result.details && typeof result.details === "object"
              ? (result.details as { fieldKey?: string | undefined }).fieldKey
              : undefined;
          if (fieldKey) {
            setState((previous) => {
              const merged = {
                ...previous,
                fieldErrors: {
                  ...requiredValue(previous.fieldErrors),
                  [fieldKey]: [formatErrorCode(result.code)],
                },
              };
              stateRef.current = merged;
              return merged;
            });
          }
          update({ saveStatus: "error", saveError: formatErrorCode(result.code) });
          ok = false;
          break;
        }
        if (ok && pendingRef.current.size === 0) {
          update({ saveStatus: "saved", saveError: null });
        }
        return ok;
      } finally {
        if (generationRef.current === generation) savingRef.current = false;
      }
    })();
    savePromiseRef.current = promise;
    try {
      return await promise;
    } finally {
      if (generationRef.current === generation) savePromiseRef.current = null;
    }
  }, [applyView, input, update]);

  const setField = useCallback(
    (fieldKey: string, value: string) => {
      if (sameValue(valuesRef.current[fieldKey], value)) return;
      valuesRef.current = { ...requiredValue(valuesRef.current), [fieldKey]: value };
      pendingRef.current.set(fieldKey, value);
      setState((previous) => {
        const merged = {
          ...previous,
          values: valuesRef.current,
          saveStatus: previous.saveStatus === "saved" ? "saving" : previous.saveStatus,
          fieldErrors: { ...requiredValue(previous.fieldErrors), [fieldKey]: [] },
        };
        stateRef.current = merged;
        return merged;
      });
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        void flush();
      }, 650);
    },
    [flush],
  );

  const retrySave = useCallback(async () => {
    await flush();
  }, [flush]);

  const resolveConflict = useCallback(
    async (choice: "server" | "local") => {
      const conflict = stateRef.current.conflict;
      if (!conflict) return;
      if (choice === "server") {
        const local = {
          ...requiredValue(valuesRef.current),
          [conflict.fieldKey]: conflict.serverValue,
        };
        valuesRef.current = local;
        update({ values: local, conflict: null, saveStatus: "saved", saveError: null });
        return;
      }
      pendingRef.current.set(conflict.fieldKey, conflict.localValue);
      update({ conflict: null, saveStatus: "saving" });
      await flush();
    },
    [flush, update],
  );

  function addUploadState(upload: FormUploadState) {
    setState((previous) => {
      const merged = {
        ...previous,
        uploads: [
          ...previous.uploads.filter((entry) => entry.clientId !== upload.clientId),
          upload,
        ],
      };
      stateRef.current = merged;
      return merged;
    });
  }

  function updateUpload(clientId: string, patch: Partial<FormUploadState>) {
    setState((previous) => {
      const merged = {
        ...previous,
        uploads: previous.uploads.map((upload) =>
          upload.clientId === clientId ? { ...upload, ...patch } : upload,
        ),
      };
      stateRef.current = merged;
      return merged;
    });
  }

  const uploadDocument = useCallback(
    async (fieldKey: string, file: File) => {
      const conversationId = input.getConversationId();
      const view = viewRef.current;
      if (!conversationId || !view) return;
      const descriptor = view.definition.documents.find(
        (document) => document.fieldKey === fieldKey,
      );
      if (!descriptor) return;
      const extension = file.name.toLowerCase().split(".").at(-1) ?? "";
      const formats = descriptor.formats.map((format) => format.toLowerCase());
      if (
        formats.length > 0 &&
        !formats.includes(extension) &&
        !(extension === "jpg" && formats.includes("jpeg"))
      ) {
        update({
          fieldErrors: {
            ...requiredValue(stateRef.current.fieldErrors),
            [fieldKey]: [`Format harus ${descriptor.formats.join("/")}.`],
          },
        });
        return;
      }
      if (file.size > descriptor.maxBytes) {
        update({
          fieldErrors: {
            ...requiredValue(stateRef.current.fieldErrors),
            [fieldKey]: [
              `Ukuran maksimum ${String(Math.floor(descriptor.maxBytes / 1024 / 1024))} MiB.`,
            ],
          },
        });
        return;
      }
      const clientId = crypto.randomUUID();
      const idempotencyKey = crypto.randomUUID();
      const replaced = view.documents[fieldKey]?.attachmentId ?? null;
      uploadTokensRef.current.set(fieldKey, clientId);
      addUploadState({
        clientId,
        fieldKey,
        file,
        status: "pending",
        progress: 0,
        attachmentId: null,
        error: null,
      });
      try {
        const intent = await createUploadIntent(conversationId, file, idempotencyKey, {
          purpose: "form_requirement",
          formFieldKey: fieldKey,
        });
        updateUpload(clientId, { status: "uploading", attachmentId: intent.attachmentId });
        await uploadFile(intent.uploadUrl, file, (progress) => {
          updateUpload(clientId, { progress });
        });
        updateUpload(clientId, { status: "finalizing", progress: 100 });
        const status = await finalizeUpload(conversationId, intent.attachmentId, idempotencyKey);
        if (status.transportState !== "ready") {
          throw new Error(status.failureCode ?? "UPLOAD_NOT_READY");
        }
        if (uploadTokensRef.current.get(fieldKey) !== clientId) {
          await deleteAttachment(conversationId, intent.attachmentId).catch(() => undefined);
          removeUploadState(clientId);
          return;
        }
        await flush();
        let saved = false;
        for (let attempt = 0; attempt < 2 && !saved; attempt += 1) {
          const current = viewRef.current;
          if (!current) break;
          const result = await patchForm({
            conversationId,
            draftId: current.draftId,
            baseRevision: current.revision,
            changeId: crypto.randomUUID(),
            changes: [],
            documents: [{ fieldKey, attachmentId: intent.attachmentId }],
          });
          if (result.ok) {
            applyView(result.data);
            saved = true;
          } else if (result.status === 409) {
            const latest = await getForm(conversationId, current.draftId);
            if (latest.ok) {
              viewRef.current = latest.data;
              serverValuesRef.current = toStrings(latest.data.values);
              valuesRef.current = {
                ...toStrings(latest.data.values),
                ...Object.fromEntries(pendingRef.current),
              };
            }
          } else {
            throw new Error(result.code);
          }
        }
        if (!saved) throw new Error("FORM_DOCUMENT_SAVE_FAILED");
        if (replaced && replaced !== intent.attachmentId) {
          await deleteAttachment(conversationId, replaced).catch(() => undefined);
        }
        updateUpload(clientId, { status: "ready", progress: 100, error: null });
        update({ fieldErrors: { ...requiredValue(stateRef.current.fieldErrors), [fieldKey]: [] } });
      } catch (error) {
        const message = error instanceof Error ? error.message : "UPLOAD_FAILED";
        updateUpload(clientId, { status: "failed", error: message });
      }
    },
    [applyView, flush, input, update],
  );

  function removeUploadState(clientId: string) {
    setState((previous) => {
      const merged = {
        ...previous,
        uploads: previous.uploads.filter((entry) => entry.clientId !== clientId),
      };
      stateRef.current = merged;
      return merged;
    });
  }

  const cancelUpload = useCallback(
    (clientId: string) => {
      const conversationId = input.getConversationId();
      const upload = stateRef.current.uploads.find((entry) => entry.clientId === clientId);
      if (!upload) return;
      if (uploadTokensRef.current.get(upload.fieldKey) === clientId) {
        uploadTokensRef.current.delete(upload.fieldKey);
      }
      removeUploadState(clientId);
      if (conversationId && upload.attachmentId) {
        void deleteAttachment(conversationId, upload.attachmentId).catch(() => undefined);
      }
    },
    [input],
  );

  const retryUpload = useCallback(
    async (clientId: string) => {
      const upload = stateRef.current.uploads.find((entry) => entry.clientId === clientId);
      if (!upload) return;
      removeUploadState(clientId);
      await uploadDocument(upload.fieldKey, upload.file);
    },
    [uploadDocument],
  );

  const removeDocument = useCallback(
    async (fieldKey: string) => {
      const conversationId = input.getConversationId();
      const view = viewRef.current;
      if (!conversationId || !view) return;
      const attachmentId = view.documents[fieldKey]?.attachmentId;
      await flush();
      const current = viewRef.current;
      if (!current) return;
      const result = await patchForm({
        conversationId,
        draftId: current.draftId,
        baseRevision: current.revision,
        changeId: crypto.randomUUID(),
        changes: [],
        documents: [{ fieldKey, attachmentId: null }],
      });
      if (result.ok) {
        applyView(result.data);
        if (attachmentId) {
          await deleteAttachment(conversationId, attachmentId).catch(() => undefined);
        }
        update({ fieldErrors: { ...requiredValue(stateRef.current.fieldErrors), [fieldKey]: [] } });
      }
    },
    [applyView, flush, input, update],
  );

  const consentDocument = useCallback(
    async (fieldKey: string): Promise<boolean> => {
      const conversationId = input.getConversationId();
      const view = viewRef.current;
      if (!conversationId || !view) return false;
      const descriptor = view.definition.documents.find(
        (document) => document.fieldKey === fieldKey,
      );
      if (!descriptor?.aiRead) return false;
      const result = await consentFormDocument({
        conversationId,
        draftId: view.draftId,
        fieldKey,
        purpose: `Membaca ${descriptor.label} untuk membantu mengisi formulir.`,
      });
      if (!result.ok) {
        update({
          submitMessage:
            result.code === "FORM_DOCUMENT_READ_NOT_ALLOWED"
              ? "Dokumen ini tidak diizinkan dibaca untuk bantuan AI."
              : "Izin baca dokumen gagal dicatat. Coba lagi.",
        });
        return false;
      }
      update({
        submitMessage:
          result.data.status === "processing"
            ? "Dokumen sedang dibaca untuk membantu mengisi formulir."
            : null,
      });
      return true;
    },
    [input, update],
  );

  const submit = useCallback(
    async (expectedDraftId?: string): Promise<void> => {
      const conversationId = input.getConversationId();
      const view = viewRef.current;
      if (!conversationId || !view) return;
      if (expectedDraftId && view.draftId !== expectedDraftId) return;
      if (
        stateRef.current.uploads.some(
          (upload) =>
            upload.status === "pending" ||
            upload.status === "uploading" ||
            upload.status === "finalizing",
        )
      ) {
        update({ submitMessage: "Tunggu unggahan dokumen selesai." });
        return;
      }
      update({ submitStatus: "checking", submitMessage: null, fieldErrors: {} });
      const saved = await flush();
      if (!saved || stateRef.current.conflict) {
        update({ submitStatus: "idle", submitMessage: "Simpan isian terlebih dahulu." });
        return;
      }
      const current = viewRef.current;
      if (
        !current ||
        current.draftId !== view.draftId ||
        input.getConversationId() !== conversationId
      )
        return;
      const result = await submitForm({
        conversationId,
        draftId: current.draftId,
        baseRevision: current.revision,
      }).catch(() => ({ ok: false as const, code: "NETWORK_ERROR", status: 0 }));
      if (!result.ok) {
        update({
          submitStatus: "idle",
          submitMessage: formatErrorCode(result.code),
        });
        return;
      }
      if (result.status === "invalid") {
        const fieldErrors: Record<string, string[]> = {};
        for (const issue of result.errors) {
          fieldErrors[issue.fieldKey] = issue.messages;
        }
        const formMessages =
          result.errors.find((issue) => issue.fieldKey === "_form")?.messages.join(" ") ?? null;
        update({
          submitStatus: "invalid",
          fieldErrors,
          submitMessage: formMessages,
        });
        return;
      }
      update({
        submitStatus: "idle",
        submitMessage: null,
      });
      if (result.status === "submitted" && result.ticketNumber) {
        if (viewRef.current) {
          viewRef.current = {
            ...requiredValue(viewRef.current),
            frozen: true,
            status: "submitted",
            values: {},
            documents: {},
          };
        }
        pendingRef.current.clear();
        valuesRef.current = {};
        serverValuesRef.current = {};
        uploadTokensRef.current.clear();
        update({
          view: viewRef.current,
          values: {},
          uploads: [],
          fieldErrors: {},
          conflict: null,
          saveError: null,
          saveStatus: "idle",
          receipt: { ticketNumber: result.ticketNumber },
        });
        input.onSubmitted?.();
        return;
      }
      if (result.status === "submitted") {
        if (viewRef.current) {
          viewRef.current = {
            ...requiredValue(viewRef.current),
            frozen: true,
            status: "submitted",
          };
          update({ view: viewRef.current });
        }
        input.onSubmitted?.();
        return;
      }
      if (viewRef.current) {
        viewRef.current = { ...requiredValue(viewRef.current), frozen: true };
        update({
          view: viewRef.current,
          submitMessage:
            "Status pengajuan belum dapat dipastikan. Draf dibekukan sampai status resmi diterima.",
        });
      }
      return;
    },
    [flush, input, update],
  );

  const dismissReceipt = useCallback(() => {
    update({ receipt: null });
  }, [update]);

  const nextDraft = useCallback(async () => {
    const conversationId = input.getConversationId();
    update({ receipt: null });
    if (!conversationId) return;

    generationRef.current += 1;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    pendingRef.current.clear();
    viewRef.current = null;
    valuesRef.current = {};
    serverValuesRef.current = {};
    uploadTokensRef.current.clear();
    update({
      ...INITIAL_STATE,
      status: "loading",
      receipt: null,
    });
    await open();
  }, [input, open, update]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  return {
    ...state,
    open,
    refresh,
    reset,
    setField,
    flush,
    retrySave,
    resolveConflict,
    uploadDocument,
    cancelUpload,
    retryUpload,
    removeDocument,
    consentDocument,
    submit,
    nextDraft,
    dismissReceipt,
  };
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
