import type { OperationDocumentPolicy, DocumentRequirement } from "@/lib/agents/types";

export const ktpDocumentRequirement: DocumentRequirement = {
  fieldKey: "ktp_scan",
  label: "Scan KTP",
  required: true,
  minFiles: 1,
  maxFiles: 3,
  allowedMimeTypes: ["image/jpeg", "application/pdf"],
  maxBytesPerFile: 10_485_760,
  maxTotalBytes: 20_971_520,
  uploadMode: "direct",
  adapterPolicyRef: null,
};

export const ktpDocumentPolicy: OperationDocumentPolicy = {
  operation: "register:complaint",
  documentFields: [ktpDocumentRequirement],
};

export const formDocumentPolicy: OperationDocumentPolicy = {
  operation: "submit:form",
  documentFields: [
    {
      fieldKey: "form_document",
      label: "Formulir Permohonan",
      required: true,
      minFiles: 1,
      maxFiles: 1,
      allowedMimeTypes: ["application/pdf", "image/jpeg"],
      maxBytesPerFile: 10_485_760,
      maxTotalBytes: 10_485_760,
      uploadMode: "upload_intent",
      adapterPolicyRef: null,
    },
  ],
};

export const multiDocumentPolicy: OperationDocumentPolicy = {
  operation: "register:multi_document",
  documentFields: [
    {
      fieldKey: "ktp_scan",
      label: "Scan KTP",
      required: true,
      minFiles: 1,
      maxFiles: 2,
      allowedMimeTypes: ["image/jpeg", "application/pdf"],
      maxBytesPerFile: 10_485_760,
      maxTotalBytes: 20_971_520,
      uploadMode: "direct",
      adapterPolicyRef: null,
    },
    {
      fieldKey: "kk_scan",
      label: "Scan KK",
      required: true,
      minFiles: 1,
      maxFiles: 1,
      allowedMimeTypes: ["image/jpeg", "application/pdf"],
      maxBytesPerFile: 10_485_760,
      maxTotalBytes: 10_485_760,
      uploadMode: "direct",
      adapterPolicyRef: null,
    },
    {
      fieldKey: "supporting_doc",
      label: "Dokumen Pendukung",
      required: false,
      minFiles: 0,
      maxFiles: 5,
      allowedMimeTypes: ["image/jpeg", "application/pdf", "text/plain"],
      maxBytesPerFile: 5_242_880,
      maxTotalBytes: 20_971_520,
      uploadMode: "opaque_reference",
      adapterPolicyRef: null,
    },
  ],
};

export const opaqueReferencePolicy: OperationDocumentPolicy = {
  operation: "verify:identity",
  documentFields: [
    {
      fieldKey: "identity_ref",
      label: "Referensi Identitas",
      required: true,
      minFiles: 1,
      maxFiles: 1,
      allowedMimeTypes: ["text/plain"],
      maxBytesPerFile: 1_048_576,
      maxTotalBytes: 1_048_576,
      uploadMode: "opaque_reference",
      adapterPolicyRef: null,
    },
  ],
};

export const uploadIntentPolicy: OperationDocumentPolicy = {
  operation: "submit:attachment",
  documentFields: [
    {
      fieldKey: "attachment_file",
      label: "Berkas Lampiran",
      required: true,
      minFiles: 1,
      maxFiles: 5,
      allowedMimeTypes: ["image/jpeg", "image/png", "application/pdf"],
      maxBytesPerFile: 10_485_760,
      maxTotalBytes: 40_971_520,
      uploadMode: "upload_intent",
      adapterPolicyRef: null,
    },
  ],
};

export const allDocumentPolicies: OperationDocumentPolicy[] = [
  ktpDocumentPolicy,
  formDocumentPolicy,
  multiDocumentPolicy,
  opaqueReferencePolicy,
  uploadIntentPolicy,
];
