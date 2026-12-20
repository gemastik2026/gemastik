import { App } from "@modelcontextprotocol/ext-apps";
import { z } from "zod";

type FormField = {
  path: string;
  label: string;
  group: string;
  control: string;
  required: boolean;
  options?: Array<{ value: string; label: string }> | undefined;
  hint?: string | null | undefined;
  maxLength?: number | null | undefined;
  readOnly?: boolean | undefined;
};

type FormGroup = { id: string; label: string; description?: string | null | undefined };

type FormDocument = {
  fieldKey: string;
  label: string;
  group: string;
  required: boolean;
  formats: string[];
  maxBytes: number;
  hint?: string | null | undefined;
};

type FormDefinition = {
  serviceName?: string | undefined;
  action?: string | undefined;
  groups?: FormGroup[] | undefined;
  fields?: FormField[] | undefined;
  documents?: FormDocument[] | undefined;
};

type FormState = {
  revision?: number | undefined;
  frozen?: boolean | undefined;
  values?: Record<string, unknown> | undefined;
  fieldErrors?: Record<string, string[]> | undefined;
  definition?: FormDefinition | undefined;
};

type HostState = FormState & {
  form?: FormState | undefined;
};

const formFieldSchema: z.ZodType<FormField> = z.object({
  path: z.string(),
  label: z.string(),
  group: z.string(),
  control: z.string(),
  required: z.boolean(),
  options: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
  hint: z.string().nullable().optional(),
  maxLength: z.number().nullable().optional(),
  readOnly: z.boolean().optional(),
});

const formGroupSchema: z.ZodType<FormGroup> = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string().nullable().optional(),
});

const formDocumentSchema: z.ZodType<FormDocument> = z.object({
  fieldKey: z.string(),
  label: z.string(),
  group: z.string(),
  required: z.boolean(),
  formats: z.array(z.string()),
  maxBytes: z.number(),
  hint: z.string().nullable().optional(),
});

const formDefinitionSchema: z.ZodType<FormDefinition> = z.object({
  serviceName: z.string().optional(),
  action: z.string().optional(),
  groups: z.array(formGroupSchema).optional(),
  fields: z.array(formFieldSchema).optional(),
  documents: z.array(formDocumentSchema).optional(),
});

const formStateObject = z.object({
  revision: z.number().optional(),
  frozen: z.boolean().optional(),
  values: z.record(z.string(), z.unknown()).optional(),
  fieldErrors: z.record(z.string(), z.array(z.string())).optional(),
  definition: formDefinitionSchema.optional(),
});

const hostStateSchema: z.ZodType<HostState> = formStateObject.extend({
  form: formStateObject.optional(),
});

function hostStateOf(value: unknown): HostState | undefined {
  const parsed = hostStateSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const root = document.getElementById("app");
const statusLine = document.getElementById("status");
const serviceTitle = document.getElementById("service");
const summaryLine = document.getElementById("summary");

const app = new App(
  { name: "Formulir layanan", version: "2.0.0" },
  { tools: {} },
  { autoResize: false },
);

let definition: FormDefinition = {};
let fields: FormField[] = [];
let groups: FormGroup[] = [];
let values: Record<string, unknown> = {};
let fieldErrors: Record<string, string[]> = {};
let frozen = false;
let revision = 0;
let lastSignature = "";
const dirty = new Map<string, string | boolean>();
const saving = new Map<string, Promise<boolean>>();

const fieldErrorsSchema = z.record(z.string(), z.array(z.string()));

function stringValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function fieldValue(field: FormField): string {
  return stringValue(values[field.path]);
}

function signatureOf(next: FormField[]): string {
  return next.map((field) => `${field.path}:${field.control}`).join("|");
}

function clearFieldError(fieldKey: string, control: HTMLElement): void {
  const messages = fieldErrors[fieldKey] ?? [];
  if (messages.length === 0) return;
  fieldErrors[fieldKey] = [];
  control.setAttribute("aria-invalid", "false");
  control.classList.remove("invalid");
  const error = document.getElementById(`error-${fieldKey}`);
  if (error) error.textContent = "";
}

function saveField(fieldKey: string): Promise<boolean> {
  const inFlight = saving.get(fieldKey);
  if (inFlight) return inFlight;
  if (!dirty.has(fieldKey)) return Promise.resolve(true);
  const value = dirty.get(fieldKey);
  if (value === undefined) return Promise.resolve(true);
  const field = fields.find((entry) => entry.path === fieldKey);
  const typed = field?.control === "checkbox" ? value === true || value === "true" : value;
  const attempt = async (remaining: number): Promise<boolean> => {
    try {
      const result = await app.callServerTool({
        name: "save_form_draft",
        arguments: {
          baseRevision: revision,
          changeId: crypto.randomUUID(),
          changes: [{ fieldKey, value: typed }],
          documents: [],
        },
      });
      if (result.isError) {
        if (remaining <= 0) return false;
        const read = await app.callServerTool({ name: "read_form_draft", arguments: {} });
        const latest = hostStateOf(read.structuredContent)?.form;
        if (latest && typeof latest.revision === "number") revision = latest.revision;
        return await attempt(remaining - 1);
      }
      const state = hostStateOf(result.structuredContent)?.form;
      if (state && typeof state.revision === "number") revision = state.revision;
      if (dirty.get(fieldKey) === value) dirty.delete(fieldKey);
      const read = await app.callServerTool({ name: "read_form_draft", arguments: {} });
      const latest = hostStateOf(read.structuredContent)?.form;
      if (latest) {
        latest.fieldErrors = fieldErrors;
        applyState(latest);
      }
      return true;
    } catch {
      return false;
    }
  };
  const promise = attempt(1).finally(() => saving.delete(fieldKey));
  saving.set(fieldKey, promise);
  return promise;
}

function createControl(field: FormField, group: HTMLElement): HTMLElement {
  const label = document.createElement("label");
  label.textContent = `${field.label}${field.required ? " *" : ""}`;
  label.setAttribute("for", `f-${field.path}`);
  group.appendChild(label);

  let control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  if (field.control === "textarea") {
    control = document.createElement("textarea");
  } else if (field.control === "select") {
    const select = document.createElement("select");
    const empty = document.createElement("option");
    empty.value = "";
    empty.textContent = "Pilih…";
    select.appendChild(empty);
    for (const option of field.options ?? []) {
      const item = document.createElement("option");
      item.value = option.value;
      item.textContent = option.label;
      select.appendChild(item);
    }
    control = select;
  } else {
    const input = document.createElement("input");
    input.type =
      field.control === "email"
        ? "email"
        : field.control === "tel"
          ? "tel"
          : field.control === "number"
            ? "number"
            : field.control === "date"
              ? "date"
              : field.control === "checkbox"
                ? "checkbox"
                : "text";
    control = input;
  }
  if (field.maxLength && control instanceof HTMLInputElement) control.maxLength = field.maxLength;
  if (field.maxLength && control instanceof HTMLTextAreaElement)
    control.maxLength = field.maxLength;
  control.id = `f-${field.path}`;
  if (control instanceof HTMLInputElement && control.type === "checkbox") {
    control.checked = fieldValue(field) === "true";
  } else {
    control.value = fieldValue(field);
  }
  if (field.readOnly) control.disabled = true;
  control.setAttribute("aria-describedby", `hint-${field.path}`);

  if (field.hint) {
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.id = `hint-${field.path}`;
    hint.textContent = field.hint;
    group.appendChild(hint);
  }

  control.addEventListener("focus", () => {
    void app.updateModelContext({ structuredContent: { fieldKey: field.path } }).catch(() => {});
  });
  control.addEventListener("input", () => {
    const next =
      control instanceof HTMLInputElement && control.type === "checkbox"
        ? control.checked
        : control.value;
    dirty.set(field.path, next);
    clearFieldError(field.path, control);
  });
  control.addEventListener("change", () => {
    const next =
      control instanceof HTMLInputElement && control.type === "checkbox"
        ? control.checked
        : control.value;
    dirty.set(field.path, next);
    void saveField(field.path).then((saved) => {
      if (statusLine) statusLine.textContent = saved ? "" : "Isian belum tersimpan.";
    });
  });
  group.appendChild(control);

  const error = document.createElement("p");
  error.id = `error-${field.path}`;
  error.className = "error";
  error.setAttribute("aria-live", "polite");
  group.appendChild(error);
  return control;
}

function render(): void {
  if (!root) return;
  root.textContent = "";
  for (const group of groups) {
    const groupFields = fields.filter((field) => field.group === group.id);
    if (groupFields.length === 0) continue;
    const set = document.createElement("fieldset");
    const legend = document.createElement("legend");
    legend.textContent = group.label;
    set.appendChild(legend);
    for (const field of groupFields) createControl(field, set);
    root.appendChild(set);
  }
}

function updateFields(): void {
  for (const field of fields) {
    const control = document.getElementById(`f-${field.path}`);
    const error = document.getElementById(`error-${field.path}`);
    if (
      !(
        control instanceof HTMLInputElement ||
        control instanceof HTMLTextAreaElement ||
        control instanceof HTMLSelectElement
      ) ||
      !error
    )
      continue;
    control.disabled = frozen || field.readOnly === true;
    if (!dirty.has(field.path) && document.activeElement !== control) {
      if (control instanceof HTMLInputElement && control.type === "checkbox") {
        control.checked = fieldValue(field) === "true";
      } else {
        control.value = fieldValue(field);
      }
    }
    const messages = [...new Set(fieldErrors[field.path] ?? [])];
    control.setAttribute("aria-invalid", messages.length > 0 ? "true" : "false");
    control.classList.toggle("invalid", messages.length > 0);
    control.setAttribute(
      "aria-describedby",
      messages.length > 0 ? `hint-${field.path} error-${field.path}` : `hint-${field.path}`,
    );
    error.textContent = messages.join(" ");
  }
}

function focusFirstError(): void {
  const invalid = root?.querySelector<HTMLElement>('[aria-invalid="true"]');
  if (!invalid) return;
  invalid.scrollIntoView({ block: "center", behavior: "smooth" });
  invalid.focus({ preventScroll: true });
}

function applyState(payload: HostState | undefined): void {
  if (!payload || typeof payload !== "object") return;
  const state = payload.form && typeof payload.form === "object" ? payload.form : payload;
  definition = state.definition ?? definition;
  const nextFields = Array.isArray(definition.fields) ? definition.fields : [];
  const signature = signatureOf(nextFields);
  const firstRender = fields.length === 0 || signature !== lastSignature;
  lastSignature = signature;
  groups = Array.isArray(definition.groups) ? definition.groups : [];
  fields = nextFields;
  values = state.values ?? {};
  fieldErrors = state.fieldErrors ?? {};
  frozen = state.frozen === true;
  if (typeof state.revision === "number") revision = state.revision;
  if (serviceTitle) serviceTitle.textContent = definition.serviceName ?? "Formulir layanan";
  if (summaryLine) {
    summaryLine.textContent = definition.action
      ? `${definition.action}. Periksa isian lalu kirim melalui tombol Kirim di panel.`
      : "";
  }
  if (firstRender) render();
  updateFields();
  focusFirstError();
}

app.addEventListener("toolinput", (params) => {
  const payload = params.arguments;
  if (isRecord(payload) && typeof payload["revision"] === "number") {
    revision = payload["revision"];
  }
});

app.addEventListener("toolresult", (params) => {
  applyState(hostStateOf(params.structuredContent));
});

app.onteardown = () => {
  dirty.clear();
  saving.clear();
  return {};
};

app.oncalltool = async (params) => {
  if (params.name === "flush_form_fields") {
    let ok = true;
    for (const key of [...dirty.keys()]) {
      if (!(await saveField(key))) ok = false;
    }
    const pending = !ok || dirty.size > 0;
    if (statusLine) statusLine.textContent = pending ? "Isian belum tersimpan." : "";
    return { isError: pending, content: [] };
  }
  if (params.name === "refresh_form") {
    const args = params.arguments;
    const fieldErrorsRaw = isRecord(args) ? args["fieldErrors"] : undefined;
    const parsedErrors = fieldErrorsSchema.safeParse(fieldErrorsRaw);
    const result = await app.callServerTool({ name: "read_form_draft", arguments: {} });
    const state = hostStateOf(result.structuredContent)?.form;
    if (state) {
      state.fieldErrors = parsedErrors.success ? parsedErrors.data : {};
      applyState(state);
    }
    return { isError: false, content: [] };
  }
  return { isError: true, content: [] };
};

void app.connect().catch(() => {
  if (statusLine) statusLine.textContent = "Formulir tidak dapat dimuat.";
});
