"use client";

import Lozenge from "@atlaskit/lozenge/new/lozenge";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

type BadgeVariant = "default" | "secondary" | "destructive" | "outline" | "ghost" | "link";

const appearances: Record<BadgeVariant, "success" | "information" | "danger" | "neutral"> = {
  default: "success",
  secondary: "information",
  destructive: "danger",
  outline: "neutral",
  ghost: "neutral",
  link: "information",
};

function Badge({
  className,
  variant = "default",
  children,
  ...props
}: {
  className?: string | undefined;
  variant?: BadgeVariant | null | undefined;
  children?: ReactNode;
  render?: unknown;
  [key: string]: unknown;
}) {
  return (
    <span data-slot="badge" className={cn("inline-flex w-fit items-center", className)} {...props}>
      <Lozenge appearance={appearances[variant ?? "default"]}>{children}</Lozenge>
    </span>
  );
}

export { Badge };
