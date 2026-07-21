export type ApplicationDraft = {
  applicantName: string;
  email: string;
  informationRequested: string;
  purpose: string;
};

export type TestApplication = {
  reference: string;
  draft: ApplicationDraft;
  status: "submitted" | "under_review" | "completed";
  idempotencyKey: string;
  inputChecksum: string;
  createdAt: string;
  updatedAt: string;
};

export type AdapterData = {
  applications: TestApplication[];
};
