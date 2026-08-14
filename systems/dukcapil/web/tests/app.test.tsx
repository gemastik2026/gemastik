import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../src/App";

describe("Dukcapil citizen and officer portal", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("shows all three high-impact services", () => {
    render(<App />);
    expect(screen.getByText("Akta Kelahiran")).toBeInTheDocument();
    expect(screen.getByText("KTP Elektronik")).toBeInTheDocument();
    expect(screen.getByText("Pindah Datang / Keluar")).toBeInTheDocument();
  });

  it("opens an accessible service draft and tracking view", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: /mulai akta kelahiran/i }));
    expect(screen.getByRole("heading", { name: /isi data akta kelahiran/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /lacak pengajuan/i }));
    expect(screen.getByLabelText(/nomor tiket/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/kode verifikasi/i)).toBeInTheDocument();
  });

  it("keeps officer decisions behind an explicit workspace tab", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: /ruang petugas/i }));
    expect(screen.getByRole("heading", { name: /ruang kerja petugas dukcapil/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /setujui/i })).toBeInTheDocument();
  });
});
