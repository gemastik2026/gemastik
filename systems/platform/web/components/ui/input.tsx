"use client";

import TextField from "@atlaskit/textfield";
import { createElement, forwardRef, type ComponentProps } from "react";
import { cn } from "@/lib/utils";

const Input = forwardRef<HTMLInputElement, ComponentProps<"input">>(function Input(
  { className, type, disabled, readOnly, required, ...props },
  ref,
) {
  const fieldProps: Record<string, unknown> = Object.assign({}, props as Record<string, unknown>, {
    ref,
    type: type ?? "text",
    isDisabled: Boolean(disabled),
    isReadOnly: Boolean(readOnly),
    isRequired: Boolean(required),
    className: cn(className),
  });
  return createElement(TextField, fieldProps);
});
export { Input };
