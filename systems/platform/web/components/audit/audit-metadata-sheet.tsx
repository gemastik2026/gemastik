"use client";

import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import type { AuditListItem } from "@/lib/audit/service";

export function AuditMetadataSheet({ event }: { event: AuditListItem }) {
  return (
    <Sheet>
      <SheetTrigger render={<Button variant="outline" size="sm" />}>
        Lihat metadata {event.action}
      </SheetTrigger>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>Metadata audit</SheetTitle>
          <SheetDescription>
            Detail metadata yang telah disanitasi untuk aktivitas {event.action}.
          </SheetDescription>
        </SheetHeader>
        <pre
          aria-label={`Metadata audit ${event.action}`}
          className="m-4 overflow-auto rounded-lg bg-muted p-4 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          tabIndex={0}
        >
          {JSON.stringify(event.metadata, null, 2)}
        </pre>
      </SheetContent>
    </Sheet>
  );
}
