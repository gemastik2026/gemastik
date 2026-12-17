import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ReviewCard } from "@/components/gov-agent/review-card";

describe("service offer card connection label", () => {
  it("shows the connection name so same-named services can be told apart", () => {
    render(
      <ReviewCard
        prompt={{
          kind: "service_offer",
          offerId: "00000000-0000-4000-8000-000000000001",
          serviceId: "00000000-0000-4000-8000-000000000002",
          serviceName: "Status Loket Uji",
          connectionName: "QA-1505-R2-Kenanga",
          institution: "DPMPTSP",
          summary: "Cek status loket Kenanga, katalog awal",
          switchingFrom: null,
          createdAt: "2026-12-14T23:45:00.000Z",
          expiresAt: "2099-12-15T00:00:00.000Z",
        }}
        onDecision={() => undefined}
        onCancel={() => undefined}
      />,
    );

    expect(screen.getByText("DPMPTSP")).toBeInTheDocument();
    expect(screen.getByText("Status Loket Uji")).toBeInTheDocument();
    expect(screen.getByText("Koneksi: QA-1505-R2-Kenanga")).toBeInTheDocument();
  });
});
