import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ServiceOfferMessage } from "@/lib/gov-agent/contracts";
import { ServiceOfferCard } from "@/components/gov-agent/review-card";

const offerId = "00000000-0000-4000-8000-000000000501";
const serviceId = "00000000-0000-4000-8000-000000000502";

function offer(overrides: Partial<ServiceOfferMessage> = {}): ServiceOfferMessage {
  return {
    kind: "service_offer",
    id: offerId,
    role: "assistant",
    serviceId,
    serviceName: "Pengajuan KTP Elektronik",
    connectionName: "Koneksi Dukcapil",
    institution: "Disdukcapil Bojonegoro",
    summary: "Ajukan KTP elektronik untuk warga.",
    switchingFrom: null,
    state: "pending",
    createdAt: "2026-12-17T03:30:00.000Z",
    expiresAt: "2099-12-17T03:45:00.000Z",
    decidedAt: null,
    activationFailed: false,
    ...overrides,
  };
}

function promptFor(value: ServiceOfferMessage) {
  return {
    kind: "service_offer" as const,
    offerId: value.id,
    serviceId: value.serviceId,
    serviceName: value.serviceName,
    connectionName: value.connectionName,
    institution: value.institution,
    summary: value.summary,
    switchingFrom: value.switchingFrom,
    createdAt: value.createdAt,
    expiresAt: value.expiresAt,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

function expectNoTimeInfo(card: HTMLElement) {
  expect(card.querySelector("time")).toBeNull();
  expect(card.querySelector(".review-card__expiry")).toBeNull();
  expect(card.textContent ?? "").not.toMatch(
    /\bWIB\b|\bBatas waktu\b|\bWaktu keputusan\b|\b\d{1,2}[.:]\d{2}\b/,
  );
}

describe("ServiceOfferCard", () => {
  it("renders pending details with activation actions and no close action or time info", async () => {
    const onDecision = vi.fn();
    const value = offer({ switchingFrom: "Permohonan Informasi" });
    const user = userEvent.setup();
    render(<ServiceOfferCard offer={value} prompt={promptFor(value)} onDecision={onDecision} />);

    expect(screen.getByText("Pengajuan KTP Elektronik")).toBeInTheDocument();
    expect(screen.getByText("Disdukcapil Bojonegoro")).toBeInTheDocument();
    expect(screen.getByText("Koneksi: Koneksi Dukcapil")).toBeInTheDocument();
    expect(screen.getByText("Ajukan KTP elektronik untuk warga.")).toBeInTheDocument();
    expect(screen.getByText("Permohonan Informasi")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Menunggu keputusan Anda");
    expect(screen.queryByRole("button", { name: /tutup/i })).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Beralih ke Pengajuan KTP Elektronik" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tolak" })).toBeInTheDocument();
    expectNoTimeInfo(screen.getByTestId("review-card"));

    const detail = screen.getByRole("button", { name: /lihat detail/i });
    expect(detail).toHaveAttribute("aria-expanded", "false");
    await user.click(detail);
    expect(detail).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByText("Batas waktu")).not.toBeInTheDocument();
    expect(screen.queryByText("Waktu keputusan")).not.toBeInTheDocument();
    expectNoTimeInfo(screen.getByTestId("review-card"));
    expect(onDecision).not.toHaveBeenCalled();
    await user.click(detail);
    expect(detail).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps both buttons locked while processing and announces processing", () => {
    const value = offer();
    render(
      <ServiceOfferCard
        offer={value}
        prompt={promptFor(value)}
        activity="processing"
        onDecision={() => undefined}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Memproses keputusan…");
    expect(
      screen.getByRole("button", { name: "Aktifkan Pengajuan KTP Elektronik" }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "Tolak" })).toBeDisabled();
  });

  it("does not allow decisions when the active prompt does not match or the card is expired", () => {
    const value = offer();
    const { rerender } = render(
      <ServiceOfferCard
        offer={value}
        prompt={{ ...promptFor(value), offerId: "00000000-0000-4000-8000-000000000599" }}
        onDecision={() => undefined}
      />,
    );
    expect(screen.queryByRole("button", { name: /Aktifkan|Tolak/ })).not.toBeInTheDocument();

    const expired = offer({ expiresAt: "2020-01-01T00:00:00.000Z" });
    rerender(
      <ServiceOfferCard offer={expired} prompt={promptFor(expired)} onDecision={() => undefined} />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Tawaran kedaluwarsa");
    expect(screen.queryByRole("button", { name: "Tolak" })).not.toBeInTheDocument();
  });

  it("shows accepted status without decision time and keeps preserved detail", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T04:00:00.000Z"));
    const onDecision = vi.fn();
    const value = offer({
      state: "accepted",
      switchingFrom: "Permohonan Informasi",
      decidedAt: "2026-12-17T03:42:00.000Z",
    });
    render(<ServiceOfferCard offer={value} prompt={null} onDecision={onDecision} />);

    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Anda menyetujui layanan ini");
    expect(status.querySelector("svg")).not.toBeNull();
    expectNoTimeInfo(screen.getByTestId("review-card"));
    expect(screen.queryByRole("button", { name: "Tolak" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Aktifkan/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /lihat detail/i }));
    expect(screen.getByText("Ajukan KTP elektronik untuk warga.")).toBeInTheDocument();
    expect(screen.getByText("Koneksi Dukcapil")).toBeInTheDocument();
    expect(screen.getByText("Permohonan Informasi")).toBeInTheDocument();
    expect(screen.queryByText("Batas waktu")).not.toBeInTheDocument();
    expect(screen.queryByText("Waktu keputusan")).not.toBeInTheDocument();
    expectNoTimeInfo(screen.getByTestId("review-card"));
  });

  it("shows rejected status without date or time even for a previous-day decision", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T04:00:00.000Z"));
    const value = offer({
      state: "rejected",
      decidedAt: "2026-12-16T03:42:00.000Z",
    });
    render(<ServiceOfferCard offer={value} prompt={null} onDecision={() => undefined} />);
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent(/^Anda menolak layanan ini$/);
    expectNoTimeInfo(screen.getByTestId("review-card"));
  });

  it("shows final expired, superseded, unavailable, and activation-failed labels without time", () => {
    const { rerender } = render(
      <ServiceOfferCard
        offer={offer({ state: "expired", decidedAt: null })}
        prompt={null}
        onDecision={() => undefined}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Tawaran kedaluwarsa");
    expect(
      screen.getByTestId("review-card").querySelector(".service-offer-card__icon svg"),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /lihat detail/i }));
    expect(screen.queryByText("Batas waktu")).not.toBeInTheDocument();
    expectNoTimeInfo(screen.getByTestId("review-card"));

    rerender(
      <ServiceOfferCard
        offer={offer({ state: "superseded", decidedAt: "2026-12-17T03:43:00.000Z" })}
        prompt={null}
        onDecision={() => undefined}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Tawaran ini sudah tidak berlaku");
    expect(screen.queryByText("Waktu keputusan")).not.toBeInTheDocument();
    expectNoTimeInfo(screen.getByTestId("review-card"));

    rerender(
      <ServiceOfferCard
        offer={offer({ state: "unavailable", decidedAt: "2026-12-17T03:44:00.000Z" })}
        prompt={null}
        onDecision={() => undefined}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Layanan tidak tersedia");
    expectNoTimeInfo(screen.getByTestId("review-card"));

    rerender(
      <ServiceOfferCard
        offer={offer({
          state: "unavailable",
          activationFailed: true,
          decidedAt: "2026-12-17T03:45:00.000Z",
        })}
        prompt={null}
        onDecision={() => undefined}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Aktivasi gagal");
    expect(screen.getByTestId("review-card")).toHaveAttribute("data-tone", "danger");
    expectNoTimeInfo(screen.getByTestId("review-card"));
  });

  it("automatically expires when the 15-minute validity period ends", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T03:30:00.000Z"));
    const onDecision = vi.fn();
    const value = offer({
      createdAt: "2026-12-17T03:30:00.000Z",
      expiresAt: "2026-12-17T03:45:00.000Z",
    });
    render(<ServiceOfferCard offer={value} prompt={promptFor(value)} onDecision={onDecision} />);

    expect(screen.getByTestId("review-card")).toHaveAttribute("data-state", "pending");
    expect(screen.getByRole("button", { name: "Aktifkan Pengajuan KTP Elektronik" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Tolak" })).toBeEnabled();

    act(() => {
      vi.advanceTimersByTime(15 * 60 * 1000 - 1_000);
    });
    expect(screen.getByTestId("review-card")).toHaveAttribute("data-state", "pending");

    act(() => {
      vi.advanceTimersByTime(1_100);
    });
    const card = screen.getByTestId("review-card");
    expect(card).toHaveAttribute("data-state", "expired");
    expect(card).toHaveAttribute("data-tone", "expired");
    expect(screen.getByRole("status")).toHaveTextContent("Tawaran kedaluwarsa");
    expect(screen.queryByRole("button", { name: "Tolak" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Aktifkan/ })).not.toBeInTheDocument();
    expect(onDecision).not.toHaveBeenCalled();
    expectNoTimeInfo(card);
  });

  it("shows checking and retry control when reload fails", async () => {
    const onCheckAgain = vi.fn();
    const user = userEvent.setup();
    const value = offer();
    const { rerender } = render(
      <ServiceOfferCard
        offer={value}
        prompt={promptFor(value)}
        activity="checking"
        onDecision={() => undefined}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Memeriksa status tawaran…");
    rerender(
      <ServiceOfferCard
        offer={value}
        prompt={promptFor(value)}
        activity="check_failed"
        onDecision={() => undefined}
        onCheckAgain={onCheckAgain}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Periksa lagi" }));
    expect(onCheckAgain).toHaveBeenCalledTimes(1);
  });

  it("moves keyboard focus to the card when decision buttons disappear", () => {
    const value = offer();
    const { rerender } = render(
      <ServiceOfferCard offer={value} prompt={promptFor(value)} onDecision={() => undefined} />,
    );
    const reject = screen.getByRole("button", { name: "Tolak" });
    reject.focus();
    expect(document.activeElement).toBe(reject);
    rerender(
      <ServiceOfferCard
        offer={offer({ state: "rejected", decidedAt: "2026-12-17T03:42:00.000Z" })}
        prompt={null}
        onDecision={() => undefined}
      />,
    );
    expect(document.activeElement).toBe(screen.getByTestId("review-card"));
  });
});
