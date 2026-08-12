import { PageHeader } from "@/components/admin/page-header";
import { InstitutionCollection } from "@/components/institutions/institution-collection";
import { InstitutionForm } from "@/components/institutions/institution-form";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { queryInstitutions, type InstitutionQuery } from "@/lib/institutions/queries";

export default async function PlatformInstitutionsPage({
  searchParams,
}: {
  searchParams: Promise<{ search?: string; status?: string; cursor?: string }>;
}) {
  const params = await searchParams;
  const query: InstitutionQuery = {};
  if (params.search) query.search = params.search;
  if (params.status === "active" || params.status === "inactive") query.status = params.status;
  if (params.cursor) query.cursor = params.cursor;

  const result = await queryInstitutions(query);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Instansi"
        description="Kelola instansi pemerintah dan akses adminnya."
        action={
          <Dialog>
            <DialogTrigger render={<Button />}>Buat instansi</DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Buat instansi</DialogTitle>
                <DialogDescription>Tambahkan instansi sebelum mengundang adminnya.</DialogDescription>
              </DialogHeader>
              <InstitutionForm />
            </DialogContent>
          </Dialog>
        }
      />
      <InstitutionCollection items={result.items} query={query} nextCursor={result.nextCursor} />
    </div>
  );
}
