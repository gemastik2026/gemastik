"use client";

import AtlasCheckbox from "@atlaskit/checkbox";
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
  return (
    <span className={cn("inline-flex", className)}>
      <AtlasCheckbox
        {...props}
        {...(id !== undefined ? { id } : {})}
        {...(name !== undefined ? { name } : {})}
        {...(checked !== undefined ? { isChecked: checked } : {})}
        {...(defaultChecked !== undefined ? { defaultChecked } : {})}
        isDisabled={Boolean(disabled)}
        {...(ariaLabel !== undefined ? { "aria-label": ariaLabel } : {})}
        {...(disabled ? { "aria-disabled": "true" as const } : {})}
        {...(ariaDescribedBy !== undefined ? { "aria-describedby": ariaDescribedBy } : {})}
        onChange={(event) => {
          onCheckedChange?.(event.currentTarget.checked);
        }}
      />
    </span>
  );
}

export { Checkbox };
