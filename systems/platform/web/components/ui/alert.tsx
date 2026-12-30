"use client";

import SectionMessage from "@atlaskit/section-message";
import type * as React from "react";
import { cn } from "@/lib/utils";

type AlertVariant = "default" | "destructive";

function Alert({
  className,
  variant = "default",
  children,
  ...props
}: React.ComponentProps<"div"> & { variant?: AlertVariant | null | undefined }) {
  return (
    <div data-slot="alert" role="alert" className={cn(className)} {...props}>
      <SectionMessage appearance={variant === "destructive" ? "error" : "information"}>
        {children}
      </SectionMessage>
    </div>
  );
}

function AlertTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-title"
      className={cn("font-semibold text-[var(--ds-text,#172b4d)]", className)}
      {...props}
    />
  );
}

function AlertDescription({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-description"
      className={cn("text-sm text-[var(--ds-text-subtle,#44546f)]", className)}
      {...props}
    />
  );
}

export { Alert, AlertTitle, AlertDescription };
