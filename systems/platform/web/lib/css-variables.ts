import type { CSSProperties } from "react";

export type StyleWithVariables = CSSProperties & Record<`--${string}`, string | number | undefined>;

export function cssVariables(values: Record<`--${string}`, string | number>): StyleWithVariables {
  return values;
}
