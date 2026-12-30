import { vi } from "vitest";

if (typeof window !== "undefined") {
  const { setBooleanFeatureFlagResolver } = await import("@atlaskit/platform-feature-flags");
  setBooleanFeatureFlagResolver(() => false);
  await import("@testing-library/jest-dom/vitest");
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    writable: true,
    value: vi.fn(),
  });
}
