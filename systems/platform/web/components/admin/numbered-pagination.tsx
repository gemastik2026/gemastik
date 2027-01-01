import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { buttonVariants } from "@/components/ui/button-variants";
import { pageNumbers, pageCount } from "@/lib/management/pagination";
import { t } from "@/lib/i18n";

export function NumberedPagination({
  page,
  pageSize,
  totalItems,
  hrefForPage,
  label = "Navigasi halaman",
  showSinglePage = false,
}: {
  page: number;
  pageSize: number;
  totalItems: number;
  hrefForPage: (page: number) => string;
  label?: string | undefined;

  showSinglePage?: boolean | undefined;
}) {
  const totalPages = pageCount(totalItems, pageSize);
  if (totalPages === 0) return null;
  if (totalPages === 1 && !showSinglePage) return null;

  const current = Math.min(Math.max(page, 1), totalPages);
  const previousHref = current > 1 ? hrefForPage(current - 1) : null;
  const nextHref = current < totalPages ? hrefForPage(current + 1) : null;
  const numbers = pageNumbers(current, totalPages);

  return (
    <nav
      aria-label={label}
      className="flex flex-wrap items-center justify-center gap-1.5 sm:justify-between"
    >
      <div className="flex items-center gap-2">
        {previousHref ? (
          <Link
            href={previousHref}
            aria-label="Halaman sebelumnya"
            className={buttonVariants({ variant: "outline" })}
          >
            <ChevronLeft aria-hidden="true" />
            Sebelumnya
          </Link>
        ) : (
          <Button variant="outline" disabled aria-label="Halaman sebelumnya">
            <ChevronLeft aria-hidden="true" />
            Sebelumnya
          </Button>
        )}
      </div>
      <ol className="flex flex-wrap items-center justify-center gap-1" aria-label="Nomor halaman">
        {numbers.map((number, index) => {
          if (number === "ellipsis") {
            return (
              <li
                key={`ellipsis-${String(index)}`}
                aria-hidden="true"
                className="px-1 text-sm text-muted-foreground"
              >
                …
              </li>
            );
          }
          const active = number === current;
          return (
            <li key={number}>
              <Link
                className={
                  buttonVariants({ variant: active ? "default" : "ghost", size: "sm" }) + " min-w-9"
                }
                aria-label={`Halaman ${String(number)}`}
                aria-current={active ? "page" : undefined}
                href={hrefForPage(number)}
              >
                {number}
              </Link>
            </li>
          );
        })}
      </ol>
      <div className="flex items-center gap-2">
        {nextHref ? (
          <Link
            href={nextHref}
            aria-label="Halaman berikutnya"
            className={buttonVariants({ variant: "outline" })}
          >
            {t("ui.berikutnya.1b4ac3d4")}
            <ChevronRight aria-hidden="true" />
          </Link>
        ) : (
          <Button variant="outline" disabled aria-label="Halaman berikutnya">
            {t("ui.berikutnya.1b4ac3d4")}
            <ChevronRight aria-hidden="true" />
          </Button>
        )}
      </div>
    </nav>
  );
}
