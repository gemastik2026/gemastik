"use client";

import ProgressBar from "@atlaskit/progress-bar";
import { createElement, type ComponentProps } from "react";
import { cn } from "@/lib/utils";

function Progress({
  className,
  value,
  ...props
}: Omit<ComponentProps<"div">, "value"> & { value?: number | null | undefined }) {
  const numericValue = typeof value === "number" && Number.isFinite(value) ? value : null;
  const progressProps =
    numericValue === null
      ? { ariaLabel: "Kemajuan", isIndeterminate: true }
      : {
          ariaLabel: "Kemajuan",
          isIndeterminate: false,
          value: Math.min(1, Math.max(0, numericValue / 100)),
        };
  return createElement(
    "div",
    Object.assign({ "data-slot": "progress", className: cn("flex w-full", className) }, props),
    createElement(ProgressBar, progressProps),
  );
}

export { Progress };
