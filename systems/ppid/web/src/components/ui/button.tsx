import type * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import type { VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button-variants";
import { renderElement } from "@/lib/render-element";
function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean | undefined;
  }) {
  const Comp = asChild ? Slot : "button";
  return renderElement(Comp, {
    "data-slot": "button",
    className: cn(buttonVariants({ variant, size, className })),
    ...props,
  });
}
export { Button };
