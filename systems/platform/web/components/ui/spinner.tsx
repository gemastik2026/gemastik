"use client";

import AtlasSpinner from "@atlaskit/spinner";
import type * as React from "react";
import { cn } from "@/lib/utils";

function Spinner({ className, "aria-label": ariaLabel, ...props }: React.ComponentProps<"span">) {
  const label = typeof ariaLabel === "string" ? ariaLabel : "Loading";
  return (
    <span
      data-slot="spinner"
      role="status"
      aria-label={label}
      className={cn("inline-flex items-center", className)}
      {...props}
    >
      <AtlasSpinner size="small" />
    </span>
  );
}

export { Spinner };
