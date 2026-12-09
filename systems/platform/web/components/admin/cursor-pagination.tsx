import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";

export function CursorPagination({
  previousHref,
  nextHref,
}: {
  previousHref: string | null;
  nextHref: string | null;
}) {
  if (!previousHref && !nextHref) return null;
  return (
    <nav aria-label="Navigasi halaman" className="flex items-center justify-between gap-3">
      {previousHref ? (
        <Button variant="outline" render={<Link href={previousHref} />}>
          <ChevronLeft aria-hidden="true" />
          Halaman sebelumnya
        </Button>
      ) : (
        <span />
      )}
      {nextHref ? (
        <Button variant="outline" render={<Link href={nextHref} />}>
          Halaman berikutnya
          <ChevronRight aria-hidden="true" />
        </Button>
      ) : (
        <span />
      )}
    </nav>
  );
}
