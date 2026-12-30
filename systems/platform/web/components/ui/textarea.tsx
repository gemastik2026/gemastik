"use client";

import TextArea from "@atlaskit/textarea";
import { createElement, forwardRef, type ComponentProps } from "react";
import { cn } from "@/lib/utils";

const Textarea = forwardRef<HTMLTextAreaElement, ComponentProps<"textarea">>(function Textarea(
  { className, disabled, readOnly, required, ...props },
  ref,
) {
  const fieldProps: Record<string, unknown> = Object.assign({}, props as Record<string, unknown>, {
    ref,
    isDisabled: Boolean(disabled),
    isReadOnly: Boolean(readOnly),
    isRequired: Boolean(required),
    resize: "vertical",
    className: cn(className),
  });
  return createElement(TextArea, fieldProps);
});
export { Textarea };
