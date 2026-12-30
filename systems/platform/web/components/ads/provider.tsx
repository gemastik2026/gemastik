"use client";

import { AppProvider } from "@atlaskit/app-provider/app-provider";
import { setBooleanFeatureFlagResolver } from "@atlaskit/platform-feature-flags";
import type { ReactNode } from "react";

setBooleanFeatureFlagResolver(() => false);

export function AdsProvider({ children }: { children: ReactNode }) {
  return <AppProvider defaultColorMode="light">{children}</AppProvider>;
}
