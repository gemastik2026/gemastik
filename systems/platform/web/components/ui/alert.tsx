"use client";

import SectionMessage from "@atlaskit/section-message";
import { createElement, type ComponentProps } from "react";
import { cn } from "@/lib/utils";

type AlertVariant = "default" | "destructive";

function Alert({
  className,
  variant = "default",
  children,
  ...props
}: ComponentProps<"div"> & { variant?: AlertVariant | null | undefined }) {
  return createElement(
    "div",
    Object.assign({ "data-slot": "alert", role: "alert", className: cn(className) }, props),
    createElement(
      SectionMessage,
      Object.assign(
        { appearance: variant === "destructive" ? ("error" as const) : ("information" as const) },
        { children },
      ),
    ),
  );
}

function AlertTitle({ className, ...props }: ComponentProps<"div">) {
  return createElement(
    "div",
    Object.assign(
      {
        "data-slot": "alert-title",
        className: cn("font-semibold text-[var(--ds-text,#172b4d)]", className),
      },
      props,
    ),
  );
}

function AlertDescription({ className, ...props }: ComponentProps<"div">) {
  return createElement(
    "div",
    Object.assign(
      {
        "data-slot": "alert-description",
        className: cn("text-sm text-[var(--ds-text-subtle,#44546f)]", className),
      },
      props,
    ),
  );
}

export { Alert, AlertTitle, AlertDescription };
