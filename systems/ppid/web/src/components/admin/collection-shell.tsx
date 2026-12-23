import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card";
import { Empty, EmptyContent } from "@/components/ui/empty";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";

type CollectionShellProps = {
  toolbar?: React.ReactNode | undefined;
  children: React.ReactNode;
  loading: boolean;
  empty?: React.ReactNode | undefined;
  error?: React.ReactNode | undefined;
  pagination?: React.ReactNode | undefined;
  className?: string | undefined;
};

function CollectionLoadingState() {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Memuat data"
      className="px-4 py-4 md:px-6 md:py-6"
    >
      <span className="sr-only">{t("ui.memuat-data.e246f20a")}</span>

      <div data-loading-view="desktop" className="hidden flex-col gap-3 @min-[900px]:flex">
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.5fr)_140px_140px_96px] gap-3">
          <Skeleton className="h-5 w-full" />
          <Skeleton className="h-5 w-full" />
          <Skeleton className="h-5 w-full" />
          <Skeleton className="h-5 w-full" />
          <Skeleton className="h-5 w-full" />
          <Skeleton className="h-5 w-full" />
        </div>
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
      </div>

      <div data-loading-view="mobile" className="flex flex-col gap-3 @min-[900px]:hidden">
        <div className="rounded-lg border p-4">
          <div className="flex flex-col gap-3">
            <Skeleton className="h-5 w-28" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-8 w-full" />
          </div>
        </div>
        <div className="rounded-lg border p-4">
          <div className="flex flex-col gap-3">
            <Skeleton className="h-5 w-28" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-8 w-full" />
          </div>
        </div>
      </div>
    </div>
  );
}

export function CollectionShell({
  toolbar,
  children,
  loading,
  empty,
  error,
  pagination,
  className,
}: CollectionShellProps) {
  const content = loading ? (
    <CollectionLoadingState />
  ) : error ? (
    <Alert variant="destructive" className="m-4 md:m-6">
      <AlertTitle>{t("ui.data-gagal-dimuat.d2bda1d5")}</AlertTitle>
      <AlertDescription>{error}</AlertDescription>
    </Alert>
  ) : empty ? (
    <div role="status" aria-live="polite">
      <Empty className="rounded-none border-0 py-10 md:py-16">
        <EmptyContent>{empty}</EmptyContent>
      </Empty>
    </div>
  ) : (
    children
  );

  const showFooter = !loading && !error && !empty && pagination;

  return (
    <section className={cn("min-w-0", className)}>
      <Card className="gap-0 overflow-hidden rounded-lg py-0">
        {toolbar ? (
          <>
            <CardHeader className="px-4 py-4 md:px-6 md:py-5">{toolbar}</CardHeader>
            <Separator />
          </>
        ) : null}

        <CardContent className="@container px-0">{content}</CardContent>

        {showFooter ? (
          <>
            <Separator />
            <CardFooter className="justify-end px-4 py-4 md:px-6">{pagination}</CardFooter>
          </>
        ) : null}
      </Card>
    </section>
  );
}
