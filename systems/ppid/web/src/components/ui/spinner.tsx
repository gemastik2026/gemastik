import { Loader2Icon } from "lucide-react";
import { cn } from "@/lib/utils";
import { renderElement } from "@/lib/render-element";
function Spinner({ className, ...props }: React.ComponentProps<"svg">) {
  return renderElement(Loader2Icon, {
    role: "status",
    "aria-label": "Loading",
    className: cn("size-4 animate-spin", className),
    ...props,
  });
}
export { Spinner };
