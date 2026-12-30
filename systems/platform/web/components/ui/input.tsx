"use client";

import TextField from "@atlaskit/textfield";
import { forwardRef, type ComponentProps } from "react";
import { cn } from "@/lib/utils";

const Input = forwardRef<HTMLInputElement, ComponentProps<"input">>(function Input(
  { className, type, disabled, readOnly, required, ...props },
  ref,
) {
  return (
    <TextField
      {...(props as Record<string, unknown>)}
      ref={ref}
      type={type ?? "text"}
      isDisabled={Boolean(disabled)}
      isReadOnly={Boolean(readOnly)}
      isRequired={Boolean(required)}
      className={cn(className)}
    />
  );
});
export { Input };
