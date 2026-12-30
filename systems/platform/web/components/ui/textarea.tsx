"use client";

import TextArea from "@atlaskit/textarea";
import { forwardRef, type ComponentProps } from "react";
import { cn } from "@/lib/utils";

const Textarea = forwardRef<HTMLTextAreaElement, ComponentProps<"textarea">>(function Textarea(
  { className, disabled, readOnly, required, ...props },
  ref,
) {
  return (
    <TextArea
      {...(props as Record<string, unknown>)}
      ref={ref}
      isDisabled={Boolean(disabled)}
      isReadOnly={Boolean(readOnly)}
      isRequired={Boolean(required)}
      resize="vertical"
      className={cn(className)}
    />
  );
});
export { Textarea };
