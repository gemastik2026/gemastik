import { PageHeader } from "@/components/admin/page-header";
import { InstitutionForm } from "@/components/institutions/institution-form";
import { InstitutionTable } from "@/components/institutions/institution-table";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { listPlatformInstitutions } from "@/lib/institutions/service";

export default async function PlatformPage() {
  const institutions = await listPlatformInstitutions();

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
      {institutions.length ? (
        <InstitutionTable institutions={institutions} />
      ) : (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>Belum ada instansi</EmptyTitle>
            <EmptyDescription>Buat instansi pertama untuk mulai mengelola workspace.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </div>
  );
}
