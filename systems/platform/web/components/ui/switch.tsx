"use client";

import AtlasToggle from "@atlaskit/toggle";
import { createElement, type ChangeEvent } from "react";
import { cn } from "@/lib/utils";

type SwitchProps = {
  className?: string | undefined;
  id?: string | undefined;
  name?: string | undefined;
  checked?: boolean | undefined;
  defaultChecked?: boolean | undefined;
  disabled?: boolean | undefined;
  "aria-label"?: string | undefined;
  onCheckedChange?: ((checked: boolean) => void) | undefined;
  size?: "sm" | "default" | undefined;
};

function Switch({
  className,
  checked,
  defaultChecked,
  disabled,
  "aria-label": ariaLabel,
  onCheckedChange,
  size = "default",
  id,
  name,
  ...props
}: SwitchProps) {
  const atlasProps = {
    ...props,
    ref: (node: HTMLInputElement | null) => {
      if (node) node.setAttribute("role", "switch");
    },
    size: size === "sm" ? ("regular" as const) : ("large" as const),
    isDisabled: Boolean(disabled),
    onChange: (event: ChangeEvent<HTMLInputElement>) => {
      onCheckedChange?.(event.currentTarget.checked);
    },
    ...(id !== undefined ? { id } : {}),
    ...(name !== undefined ? { name } : {}),
    ...(checked !== undefined ? { isChecked: checked } : {}),
    ...(defaultChecked !== undefined ? { defaultChecked } : {}),
    ...(ariaLabel !== undefined ? { label: ariaLabel } : {}),
  };
  return createElement(
    "span",
    { className: cn("inline-flex", className) },
    createElement(AtlasToggle, atlasProps),
  );
}

export { Switch };
