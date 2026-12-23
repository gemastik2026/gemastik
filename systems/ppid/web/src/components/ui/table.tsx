import type * as React from "react";
import { cn } from "@/lib/utils";
import { renderElement } from "@/lib/render-element";
function Table({ className, ...props }: React.ComponentProps<"table">) {
  return (
    <div data-slot="table-container" className="relative w-full overflow-x-auto">
      {renderElement("table", {
        "data-slot": "table",
        className: cn("w-full caption-bottom text-sm", className),
        ...props,
      })}
    </div>
  );
}
function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return renderElement("thead", {
    "data-slot": "table-header",
    className: cn("bg-muted/50 [&_tr]:border-b", className),
    ...props,
  });
}
function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return renderElement("tbody", {
    "data-slot": "table-body",
    className: cn("[&_tr:last-child]:border-0", className),
    ...props,
  });
}
function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  return renderElement("tr", {
    "data-slot": "table-row",
    className: cn(
      "hover:bg-muted/50 data-[state=selected]:bg-muted border-b transition-colors",
      className,
    ),
    ...props,
  });
}
function TableHead({ className, ...props }: React.ComponentProps<"th">) {
  return renderElement("th", {
    "data-slot": "table-head",
    className: cn(
      "text-foreground h-12 px-4 text-center align-middle text-xs leading-4 font-semibold whitespace-nowrap first:pl-6 last:pr-6 [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]",
      className,
    ),
    ...props,
  });
}
function TableCell({ className, ...props }: React.ComponentProps<"td">) {
  return renderElement("td", {
    "data-slot": "table-cell",
    className: cn(
      "px-4 py-3 text-center align-middle whitespace-nowrap first:pl-6 last:pr-6 [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]",
      className,
    ),
    ...props,
  });
}
export { Table, TableHeader, TableBody, TableHead, TableRow, TableCell };
