"use client";

import ProgressBar from "@atlaskit/progress-bar";
import type * as React from "react";
import { cn } from "@/lib/utils";

function Progress({
  className,
  value,
  ...props
}: Omit<React.ComponentProps<"div">, "value"> & { value?: number | null | undefined }) {
  const numericValue = typeof value === "number" && Number.isFinite(value) ? value : null;
  return (
    <div data-slot="progress" className={cn("flex w-full", className)} {...props}>
      <ProgressBar
        ariaLabel="Kemajuan"
        isIndeterminate={numericValue === null}
        {...(numericValue === null ? {} : { value: Math.min(1, Math.max(0, numericValue / 100)) })}
      />
    </div>
  );
}

export { Progress };
