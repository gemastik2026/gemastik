import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert"
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card"
import { Empty, EmptyContent } from "@/components/ui/empty"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"

type CollectionShellProps = {
  toolbar?: React.ReactNode
  children: React.ReactNode
  loading: boolean
  empty?: React.ReactNode
  error?: React.ReactNode
  pagination?: React.ReactNode
  className?: string
}

function CollectionLoadingState() {
  return (
    <div className="flex flex-col gap-3 px-4 py-4 md:px-6 md:py-6">
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-10 w-full" />
    </div>
  )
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
      <AlertTitle>Data gagal dimuat</AlertTitle>
      <AlertDescription>{error}</AlertDescription>
    </Alert>
  ) : empty ? (
    <Empty className="rounded-none border-0 py-10 md:py-16">
      <EmptyContent>{empty}</EmptyContent>
    </Empty>
  ) : (
    children
  )

  const showFooter = !loading && !error && !empty && pagination

  return (
    <section className={className}>
      <Card className="gap-0 overflow-hidden py-0">
        {toolbar ? (
          <>
            <CardHeader className="px-4 py-4 md:px-6 md:py-5">
              {toolbar}
            </CardHeader>
            <Separator />
          </>
        ) : null}

        <CardContent className="px-0">{content}</CardContent>

        {showFooter ? (
          <>
            <Separator />
            <CardFooter className="justify-end px-4 py-4 md:px-6">
              {pagination}
            </CardFooter>
          </>
        ) : null}
      </Card>
    </section>
  )
}
