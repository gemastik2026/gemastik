import { Skeleton } from "@/components/ui/skeleton";

export default function ManagementLoading() {
  return (
    <div role="status" aria-label="Memuat halaman" className="management-frame flex flex-col gap-6">
      <Skeleton className="h-9 w-64" />
      <Skeleton className="h-24 w-full rounded-[20px]" />
      <Skeleton className="h-72 w-full rounded-[20px]" />
    </div>
  );
}
