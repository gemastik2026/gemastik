import { buildSync } from "esbuild";

export const PPID_INFORMATION_FORM_APP_URI = "ui://ppid/permohonan-informasi.html";

/**
 * Minimal MCP App for the PPID pilot. The resource runs inside a sandboxed
 * iframe without same-origin access or network. The host sends the original
 * tool arguments through `ui/notifications/tool-input` and the initial UI state
 * through `ui/notifications/tool-result`. Field edits go through the Gov-Agent
 * app-only `save_form_draft` tool, and the host calls the view-owned
 * `refresh_form` tool after every save.
 */
const html = `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Formulir PPID</title>
<style>
  :root { color-scheme: light; font-family: Inter, system-ui, sans-serif; }
  body { margin: 0; padding: 16px; color: #18233a; background: #f8fbff; font-size: 14px; }
  header { margin-bottom: 14px; }
  h1 { font-size: 16px; margin: 0 0 4px; }
  p { margin: 0; color: #5d687b; font-size: 12px; line-height: 1.45; }
  fieldset { border: 1px solid #dde7f5; border-radius: 12px; background: #fff; margin: 0 0 12px; padding: 12px; }
  legend { padding: 0 6px; font-weight: 700; font-size: 12px; }
  label { display: block; margin-top: 10px; font-size: 12px; font-weight: 600; }
  label:first-of-type { margin-top: 0; }
  input, textarea, select { width: 100%; box-sizing: border-box; margin-top: 4px; padding: 8px 9px; border: 1px solid #c9d6e8; border-radius: 8px; font: inherit; font-size: 13px; background: #fff; }
  input[type="checkbox"] { width: auto; margin-right: 6px; }
  textarea { min-height: 72px; resize: vertical; }
  .invalid, [aria-invalid="true"] { border-color: #b42318 !important; background: #fff4f2 !important; }
  .error { margin-top: 4px; color: #8a1c12; font-size: 12px; font-weight: 700; line-height: 1.4; }
  .hint { margin-top: 4px; color: #536078; font-size: 11px; }
  .status { min-height: 18px; margin-top: 8px; color: #5b2aa8; font-size: 12px; }
  .hidden { display: none; }
</style>
</head>
<body>
<header>
  <h1 id="service">Formulir layanan</h1>
</header>
<main id="app" aria-live="polite">Menunggu data formulir…</main>
<div class="status" id="status" role="status"></div>
<script>
import { App } from "@modelcontextprotocol/ext-apps";
(function () {
  var groups = [];
  var fields = [];
  var values = {};
  var fieldErrors = {};
  var frozen = false;
  var revision = 0;
  var lastFieldSignature = "";
  var root = document.getElementById("app");
  var status = document.getElementById("status");

  const app = new App(
    { name: "Formulir PPID", version: "1.0.0" },
    { tools: {} },
    { autoResize: false },
  );
  const dirty = new Map();
  const saving = new Map();

  function fieldValue(field) {
    return values[field.path] == null ? "" : String(values[field.path]);
  }

  function saveField(fieldKey) {
    if (saving.has(fieldKey)) return saving.get(fieldKey);
    if (!dirty.has(fieldKey)) return Promise.resolve(true);
    var value = dirty.get(fieldKey);
    var field = fields.find(function (entry) { return entry.path === fieldKey; });
    var typed = value;
    if (field && field.control === "checkbox") typed = value === "true";
    var attempt = function (remaining) {
      return app.callServerTool({
        name: "save_form_draft",
        arguments: {
          baseRevision: revision,
          changeId: crypto.randomUUID(),
          changes: [{ fieldKey: fieldKey, value: typed }],
          documents: [],
        },
      }).then(function (result) {
        if (result.isError) {
          if (remaining <= 0) return false;
          return app.callServerTool({ name: "read_form_draft", arguments: {} }).then(function (read) {
            var latest = read.structuredContent && read.structuredContent.form;
            if (latest && typeof latest.revision === "number") revision = latest.revision;
            return attempt(remaining - 1);
          }).catch(function () { return false; });
        }
        var state = result.structuredContent && result.structuredContent.form;
        if (state && typeof state.revision === "number") revision = state.revision;
        if (dirty.get(fieldKey) === value) dirty.delete(fieldKey);
        return app.callServerTool({ name: "read_form_draft", arguments: {} }).then(function (read) {
          var latest = read.structuredContent && read.structuredContent.form;
          if (latest) {
            latest.fieldErrors = fieldErrors;
            applyState(latest);
          }
          return true;
        }).catch(function () { return true; });
      });
    };
    var save = attempt(1).catch(function () { return false; }).finally(function () {
      saving.delete(fieldKey);
    });
    saving.set(fieldKey, save);
    return save;
  }

  function applyState(payload) {
    if (!payload || typeof payload !== "object") return;
    var definition = payload.definition && typeof payload.definition === "object"
      ? payload.definition
      : payload;
    var signature = (Array.isArray(definition.fields) ? definition.fields : []).map(function (field) {
      return field.path + ":" + field.control;
    }).join("|");
    var firstRender = fields.length === 0 || signature !== lastFieldSignature;
    lastFieldSignature = signature;
    groups = Array.isArray(definition.groups) ? definition.groups : [];
    fields = Array.isArray(definition.fields) ? definition.fields : [];
    values = payload.values || definition.values || {};
    fieldErrors = payload.fieldErrors || {};
    frozen = payload.frozen === true;
    if (typeof payload.revision === "number") revision = payload.revision;
    document.getElementById("service").textContent =
      definition.serviceName || payload.serviceName || "Formulir layanan";
    if (firstRender) render();
    updateFields();
    var invalidKeys = Object.keys(fieldErrors).filter(function (key) {
      return (fieldErrors[key] || []).length > 0;
    }).sort().join(",");
    if (invalidKeys) {
      var invalid = root.querySelector('[aria-invalid="true"]');
      if (invalid) {
        invalid.scrollIntoView({ block: "center", behavior: "smooth" });
        invalid.focus({ preventScroll: true });
      }
    }
  }

  function render() {
    root.textContent = "";
    groups.forEach(function (group) {
      var groupFields = fields.filter(function (field) { return field.group === group.id; });
      if (groupFields.length === 0) return;
      var set = document.createElement("fieldset");
      var legend = document.createElement("legend");
      legend.textContent = group.label;
      set.appendChild(legend);
      groupFields.forEach(function (field) {
        var label = document.createElement("label");
        label.textContent = field.label + (field.required ? " *" : "");
        label.setAttribute("for", "f-" + field.path);
        set.appendChild(label);
        var control;
        if (field.control === "textarea") {
          control = document.createElement("textarea");
        } else if (field.control === "select") {
          control = document.createElement("select");
          var empty = document.createElement("option");
          empty.value = "";
          empty.textContent = "Pilih…";
          control.appendChild(empty);
          (field.options || []).forEach(function (option) {
            var item = document.createElement("option");
            item.value = option.value;
            item.textContent = option.label;
            control.appendChild(item);
          });
        } else if (field.control === "checkbox") {
          control = document.createElement("input");
          control.type = "checkbox";
        } else {
          control = document.createElement("input");
          control.type =
            field.control === "email" ? "email"
              : field.control === "tel" ? "tel"
                : field.control === "number" ? "number"
                  : field.control === "date" ? "date"
                    : "text";
        }
        if (field.maxLength && field.control !== "checkbox") {
          control.maxLength = field.maxLength;
        }
        control.id = "f-" + field.path;
        control.value = fieldValue(field);
        if (field.control === "checkbox") control.checked = fieldValue(field) === "true";
        if (field.readOnly) control.disabled = true;
        control.setAttribute("aria-describedby", "hint-" + field.path);
        if (field.hint) {
          var hint = document.createElement("p");
          hint.className = "hint";
          hint.id = "hint-" + field.path;
          hint.textContent = field.hint;
          set.appendChild(hint);
        }
        control.addEventListener("focus", function () {
          void app.updateModelContext({ structuredContent: { fieldKey: field.path } }).catch(function () {});
        });
        control.addEventListener("input", function () {
          var next = field.control === "checkbox" ? (control.checked ? "true" : "false") : control.value;
          dirty.set(field.path, next);
          clearFieldError(field.path, control);
        });
        control.addEventListener("change", function () {
          var next = field.control === "checkbox" ? (control.checked ? "true" : "false") : control.value;
          dirty.set(field.path, next);
          void saveField(field.path).then(function (saved) {
            status.textContent = saved ? "" : "Isian belum tersimpan.";
          });
        });
        set.appendChild(control);
        var error = document.createElement("p");
        error.id = "error-" + field.path;
        error.className = "error";
        error.setAttribute("aria-live", "polite");
        set.appendChild(error);
      });
      root.appendChild(set);
    });
  }

  function clearFieldError(fieldKey, control) {
    var messages = fieldErrors[fieldKey] || [];
    if (messages.length === 0) return;
    fieldErrors[fieldKey] = [];
    control.setAttribute("aria-invalid", "false");
    control.classList.remove("invalid");
    var error = document.getElementById("error-" + fieldKey);
    if (error) error.textContent = "";
    control.setAttribute("aria-describedby", "hint-" + fieldKey);
  }

  function updateFields() {
    fields.forEach(function (field) {
      var control = document.getElementById("f-" + field.path);
      var error = document.getElementById("error-" + field.path);
      if (!control || !error) return;
      control.disabled = frozen || field.readOnly === true;
      if (!dirty.has(field.path) && document.activeElement !== control) {
        var value = fieldValue(field);
        if (field.control === "checkbox") control.checked = value === "true";
        else control.value = value;
      }
      var messages = Array.from(new Set(fieldErrors[field.path] || []));
      control.setAttribute("aria-invalid", messages.length > 0 ? "true" : "false");
      control.classList.toggle("invalid", messages.length > 0);
      control.setAttribute(
        "aria-describedby",
        messages.length > 0 ? "hint-" + field.path + " error-" + field.path : "hint-" + field.path,
      );
      var message = messages.join(" ");
      if (error.textContent !== message) error.textContent = message;
    });
  }

  app.ontoolinput = function (params) {
    // Keep the original tool arguments for reference. The UI state arrives in
    // the separate tool-result notification, as required by MCP Apps.
    var payload = (params && params.arguments) || {};
    if (typeof payload.revision === "number") revision = payload.revision;
  };

  app.ontoolresult = function (params) {
    var state = params && params.structuredContent && params.structuredContent.form;
    if (state) applyState(state);
  };

  app.oncalltool = async function (params) {
    if (params.name === "flush_form_fields") {
      var ok = true;
      var keys = Array.from(dirty.keys());
      for (var index = 0; index < keys.length; index += 1) {
        if (!(await saveField(keys[index]))) ok = false;
      }
      var pending = !ok || dirty.size > 0;
      status.textContent = pending ? "Isian belum tersimpan." : "";
      return { isError: pending, content: [] };
    }
    if (params.name === "refresh_form") {
      var args = (params && params.arguments) || {};
      var result = await app.callServerTool({ name: "read_form_draft", arguments: {} });
      var state = result.structuredContent && result.structuredContent.form;
      if (state) {
        state.fieldErrors = args.fieldErrors || {};
        applyState(state);
      }
      return { isError: false, content: [] };
    }
    return { isError: true, content: [] };
  };

  void app.connect().catch(function () { status.textContent = "Formulir tidak dapat dimuat."; });
})();
</script>
</body>
</html>`;

export const PPID_INFORMATION_FORM_APP_HTML = html.replace(
  /<script>([\s\S]*?)<\/script>/,
  (_match, source: string) => {
    const result = buildSync({
      stdin: { contents: source, resolveDir: __dirname },
      bundle: true,
      format: "iife",
      platform: "browser",
      minify: true,
      write: false,
    });
    const script = result.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
    return `<script>${script}</script>`;
  },
);
