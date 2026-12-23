import { cn } from "@/lib/utils";
import { renderElement } from "@/lib/render-element";
function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return renderElement("div", {
    "data-slot": "skeleton",
    className: cn("bg-accent animate-pulse rounded-md", className),
    ...props,
  });
}
export { Skeleton };
