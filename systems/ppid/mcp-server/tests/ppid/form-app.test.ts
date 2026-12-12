import { describe, expect, it } from "vitest";
import { PPID_INFORMATION_FORM_APP_HTML } from "../../src/ppid/form-app";

describe("PPID MCP App", () => {
  it("uses app-only draft tools and accessible field validation", () => {
    expect(PPID_INFORMATION_FORM_APP_HTML).toContain("save_form_draft");
    expect(PPID_INFORMATION_FORM_APP_HTML).toContain("read_form_draft");
    expect(PPID_INFORMATION_FORM_APP_HTML).toContain("refresh_form");
    expect(PPID_INFORMATION_FORM_APP_HTML).toContain("flush_form_fields");
    expect(PPID_INFORMATION_FORM_APP_HTML).toContain("aria-invalid");
    expect(PPID_INFORMATION_FORM_APP_HTML).toContain("aria-describedby");
    expect(PPID_INFORMATION_FORM_APP_HTML).toContain("invalid");
    expect(PPID_INFORMATION_FORM_APP_HTML).toContain("error-");
    expect(PPID_INFORMATION_FORM_APP_HTML).toContain("fieldErrors");
  });
});
