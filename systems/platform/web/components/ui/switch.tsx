"use client";

import AtlasToggle from "@atlaskit/toggle";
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
  return (
    <span className={cn("inline-flex", className)}>
      <AtlasToggle
        {...props}
        {...(id !== undefined ? { id } : {})}
        {...(name !== undefined ? { name } : {})}
        ref={(node) => {
          if (node) node.setAttribute("role", "switch");
        }}
        size={size === "sm" ? "regular" : "large"}
        {...(checked !== undefined ? { isChecked: checked } : {})}
        {...(defaultChecked !== undefined ? { defaultChecked } : {})}
        isDisabled={Boolean(disabled)}
        {...(ariaLabel !== undefined ? { label: ariaLabel } : {})}
        onChange={(event) => {
          onCheckedChange?.(event.currentTarget.checked);
        }}
      />
    </span>
  );
}

export { Switch };
