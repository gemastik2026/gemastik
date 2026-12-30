"use client";

import Lozenge from "@atlaskit/lozenge/new/lozenge";
import { createElement, type ReactNode } from "react";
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
  return createElement(
    "span",
    Object.assign(
      { "data-slot": "badge", className: cn("inline-flex w-fit items-center", className) },
      props,
    ),
    createElement(Lozenge, { appearance: appearances[variant ?? "default"] }, children),
  );
}

export { Badge };
