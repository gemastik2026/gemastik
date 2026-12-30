"use client";

import AtlasSpinner from "@atlaskit/spinner";
import { createElement, type ComponentProps } from "react";
import { cn } from "@/lib/utils";

function Spinner({ className, "aria-label": ariaLabel, ...props }: ComponentProps<"span">) {
  const label = typeof ariaLabel === "string" ? ariaLabel : "Loading";
  return createElement(
    "span",
    Object.assign(
      {
        "data-slot": "spinner",
        role: "status",
        "aria-label": label,
        className: cn("inline-flex items-center", className),
      },
      props,
    ),
    createElement(AtlasSpinner, { size: "small" }),
  );
}

export { Spinner };
