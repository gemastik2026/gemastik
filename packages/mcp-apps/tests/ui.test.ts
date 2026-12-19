import { describe, expect, it } from "vitest";
import { FORM_APP_HTML, STATUS_APP_HTML } from "../src/ui-generated.js";

describe("shared form app UI", () => {
  it("does not render a duplicate document summary inside the form app", () => {
    expect(FORM_APP_HTML).not.toContain("belum terlampir");
    expect(FORM_APP_HTML).not.toContain("Berkas diunggah melalui panel dokumen");
    expect(FORM_APP_HTML).not.toContain('id="documents"');
    expect(FORM_APP_HTML).not.toContain(".document--ready");
  });

  it("keeps draft tools and field validation wiring", () => {
    for (const tool of [
      "save_form_draft",
      "read_form_draft",
      "refresh_form",
      "flush_form_fields",
    ]) {
      expect(FORM_APP_HTML).toContain(tool);
    }
    expect(FORM_APP_HTML).toContain("aria-invalid");
    expect(FORM_APP_HTML).toContain("aria-describedby");
  });

  it("wires SDK lifecycle listeners and teardown handlers", () => {
    expect(FORM_APP_HTML).toContain("addEventListener(`toolinput`");
    for (const html of [FORM_APP_HTML, STATUS_APP_HTML]) {
      expect(html).toContain("addEventListener(`toolresult`");
      expect(html).toContain(".onteardown=");
    }
  });
});
