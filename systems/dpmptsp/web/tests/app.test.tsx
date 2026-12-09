import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../src/App";

function setPath(path: string) {
  window.history.replaceState({}, "", path);
}

describe("DPMPTSP admin workspace", () => {
  beforeEach(() => {
    setPath("/");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        json: async () => ({ detail: "Sesi tidak valid" }),
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("redirects an anonymous root to the dark admin login without public content", async () => {
    render(<App />);
    expect(
      await screen.findByRole("heading", { name: /masuk ke workspace admin dpmptsp/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/layanan usaha|mulai pengajuan|lacak pengajuan/i),
    ).not.toBeInTheDocument();
  });

  it("renders operational counts and a real queue only after auth", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: string) => {
        if (input.endsWith("/api/auth/me"))
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ id: "admin-1", username: "petugas" }),
          });
        if (input.endsWith("/api/admin/dashboard/summary"))
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ total: 4, queued: 1, under_review: 1, approved: 2, rejected: 0 }),
          });
        if (input.includes("/api/admin/applications"))
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              items: [
                {
                  ticket_number: "DPM-2026-ABCD",
                  service_code: "research_clearance",
                  applicant: "K***",
                  status: "under_review",
                  created_at: "2026-08-14T00:00:00Z",
                  updated_at: "2026-08-14T00:00:00Z",
                },
              ],
              total: 1,
              page: 1,
              page_size: 25,
            }),
          });
        return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
      }),
    );
    render(<App />);
    expect(await screen.findByText("Workspace Admin DPMPTSP")).toBeInTheDocument();
    expect(await screen.findByText("DPM-2026-ABCD")).toBeInTheDocument();
    expect(screen.getByText("4")).toBeInTheDocument();
    expect(screen.queryByText("DPM-2026-DEMO")).not.toBeInTheDocument();
  });

  it("opens a reason dialog from an authenticated application detail", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: string) => {
        if (input.endsWith("/api/auth/me"))
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ id: "admin-1", username: "petugas" }),
          });
        if (input.includes("/api/admin/applications/"))
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              ticket_number: "DPM-2026-ABCD",
              service_code: "research_clearance",
              applicant: "K***",
              status: "under_review",
              payload: { project_title: "Pemetaan" },
              documents: [
                {
                  field_key: "research_letter",
                  document_id: "doc-1",
                  filename: "surat-rekomendasi.pdf",
                  mime_type: "application/pdf",
                  size_bytes: 2048,
                },
              ],
              events: [],
            }),
          });
        if (input.endsWith("/api/admin/dashboard/summary"))
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ total: 1, queued: 0, under_review: 1, approved: 0, rejected: 0 }),
          });
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            items: [
              {
                ticket_number: "DPM-2026-ABCD",
                service_code: "research_clearance",
                applicant: "K***",
                status: "under_review",
                created_at: "2026-08-14T00:00:00Z",
                updated_at: "2026-08-14T00:00:00Z",
              },
            ],
            total: 1,
            page: 1,
            page_size: 25,
          }),
        });
      }),
    );
    render(<App />);
    await screen.findByText("DPM-2026-ABCD");
    fireEvent.click(screen.getByRole("button", { name: /buka detail dpm-2026-abcd/i }));
    expect(await screen.findByRole("heading", { name: /detail pengajuan/i })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /unduh surat-rekomendasi.pdf/i }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /tinjau pengajuan|catat keputusan/i }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});
