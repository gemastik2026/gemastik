"use client";

import AtlasCheckbox from "@atlaskit/checkbox";
import { createElement, type ChangeEvent } from "react";
import { cn } from "@/lib/utils";

type CheckboxProps = {
  className?: string | undefined;
  id?: string | undefined;
  name?: string | undefined;
  checked?: boolean | undefined;
  defaultChecked?: boolean | undefined;
  disabled?: boolean | undefined;
  "aria-label"?: string | undefined;
  "aria-describedby"?: string | undefined;
  onCheckedChange?: ((checked: boolean) => void) | undefined;
  ref?: React.Ref<HTMLInputElement> | undefined;
};

function Checkbox({
  className,
  checked,
  defaultChecked,
  disabled,
  onCheckedChange,
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
  id,
  name,
  ...props
}: CheckboxProps) {
  const atlasProps = {
    ...props,
    isDisabled: Boolean(disabled),
    onChange: (event: ChangeEvent<HTMLInputElement>) => {
      onCheckedChange?.(event.currentTarget.checked);
    },
    ...(id !== undefined ? { id } : {}),
    ...(name !== undefined ? { name } : {}),
    ...(checked !== undefined ? { isChecked: checked } : {}),
    ...(defaultChecked !== undefined ? { defaultChecked } : {}),
    ...(ariaLabel !== undefined ? { "aria-label": ariaLabel } : {}),
    ...(disabled ? { "aria-disabled": "true" as const } : {}),
    ...(ariaDescribedBy !== undefined ? { "aria-describedby": ariaDescribedBy } : {}),
  };
  return createElement(
    "span",
    { className: cn("inline-flex", className) },
    createElement(AtlasCheckbox, atlasProps),
  );
}

export { Checkbox };
