import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../src/App";

describe("DPMPTSP citizen and officer portal", () => {
  beforeEach(() => vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline"))));
  afterEach(() => vi.unstubAllGlobals());

  it("shows all three services and the external handoff boundary", () => {
    render(<App />);
    expect(screen.getByText("Rekomendasi Penelitian")).toBeInTheDocument();
    expect(screen.getByText("Izin Reklame")).toBeInTheDocument();
    expect(screen.getByText("Izin Tenaga Kesehatan")).toBeInTheDocument();
    expect(screen.getByText(/tahap lanjutan dapat memerlukan OSS/i)).toBeInTheDocument();
  });

  it("opens a service draft and officer decision controls", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: /mulai izin reklame/i }));
    expect(screen.getByRole("heading", { name: /isi data izin reklame/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /ruang petugas/i }));
    expect(screen.getByRole("heading", { name: /ruang kerja petugas dpmptsp/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /tolak/i })).toBeInTheDocument();
  });
});
