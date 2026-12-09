import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../src/App";

function setPath(path: string) {
  window.history.replaceState({}, "", path);
}

describe("Dukcapil admin workspace", () => {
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

  it("redirects an anonymous root to the admin login without public service content", async () => {
    render(<App />);
    expect(
      await screen.findByRole("heading", { name: /masuk ke workspace admin dukcapil/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/layanan warga|mulai pengajuan|lacak pengajuan/i),
    ).not.toBeInTheDocument();
  });

  it("loads real summary/list data only after a valid session", async () => {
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
            json: async () => ({ total: 12, queued: 3, under_review: 2, approved: 6, rejected: 1 }),
          });
        if (input.includes("/api/admin/applications"))
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              items: [
                {
                  ticket_number: "DKP-2026-ABCD",
                  service_code: "birth_certificate",
                  applicant: "S***",
                  status: "submitted",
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
    expect(await screen.findByText("Workspace Admin Dukcapil")).toBeInTheDocument();
    expect(await screen.findByText("12")).toBeInTheDocument();
    expect(screen.getByText("DKP-2026-ABCD")).toBeInTheDocument();
    expect(screen.queryByText("DKP-2026-DEMO")).not.toBeInTheDocument();
  });

  it("requires a structured reason before recording a decision", async () => {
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
              ticket_number: "DKP-2026-ABCD",
              service_code: "birth_certificate",
              applicant: "S***",
              status: "submitted",
              payload: { full_name: "Sari" },
              documents: [
                {
                  field_key: "birth_document",
                  document_id: "doc-1",
                  filename: "surat-lahir.pdf",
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
            json: async () => ({ total: 1, queued: 1, under_review: 0, approved: 0, rejected: 0 }),
          });
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            items: [
              {
                ticket_number: "DKP-2026-ABCD",
                service_code: "birth_certificate",
                applicant: "S***",
                status: "submitted",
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
    await screen.findByText("DKP-2026-ABCD");
    fireEvent.click(screen.getByRole("button", { name: /buka detail dkp-2026-abcd/i }));
    expect(await screen.findByRole("heading", { name: /detail pengajuan/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /unduh surat-lahir.pdf/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /tinjau pengajuan/i }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /simpan keputusan/i }));
    expect(screen.getByText(/alasan wajib diisi/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/alasan keputusan/i), {
      target: { value: "Berkas lengkap" },
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /simpan keputusan/i })).toBeEnabled(),
    );
  });
});
