import { cn } from "@/lib/utils";
import { Loader2Icon } from "lucide-react";
import { renderElement } from "@/lib/render-element";
function Spinner({ className, ...props }: React.ComponentProps<"svg">) {
  return renderElement(Loader2Icon, {
    "data-slot": "spinner",
    role: "status",
    "aria-label": "Loading",
    className: cn("size-4 animate-spin", className),
    ...props,
  });
}
export { Spinner };
