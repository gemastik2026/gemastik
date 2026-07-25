import { notFound } from "next/navigation";
import { PageHeader } from "@/components/admin/page-header";
import { StatusBadge } from "@/components/admin/status-badge";
import { InvitationForm } from "@/components/institutions/invitation-form";
import { InstitutionLogoForm } from "@/components/institutions/institution-logo-form";
import { MemberTable } from "@/components/institutions/member-table";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { getPlatformInstitutionDetail } from "@/lib/institutions/service";

function formatDate(value: string) {
  return new Intl.DateTimeFormat("id-ID", { dateStyle: "medium" }).format(new Date(value));
}

export default async function InstitutionDetailPage({
  params,
}: {
  params: Promise<{ institutionId: string }>;
}) {
  const { institutionId } = await params;
  const detail = await getPlatformInstitutionDetail(institutionId);
  if (!detail) notFound();

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={detail.institution.name}
        description={`Slug: ${detail.institution.slug}`}
      />
      <Card>
        <CardHeader>
          <CardTitle>Metadata instansi</CardTitle>
          <CardDescription>Informasi non-sensitif untuk pengelolaan platform.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          <p>Status: <StatusBadge status={detail.institution.status} /></p>
          <p>ID instansi: {detail.institution.id}</p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Logo instansi</CardTitle>
          <CardDescription>Logo akan tampil pada sidebar seluruh workspace instansi ini.</CardDescription>
        </CardHeader>
        <CardContent>
          <InstitutionLogoForm
            institutionId={detail.institution.id}
            institutionName={detail.institution.name}
            logoUrl={detail.institution.logoUrl}
          />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Undang admin instansi</CardTitle>
          <CardDescription>Undangan berlaku tujuh hari dan tidak menampilkan tautan rahasia di aplikasi.</CardDescription>
        </CardHeader>
        <CardContent>
          <p className="mb-4 text-sm text-muted-foreground">
            Gunakan email yang sama untuk mengirim ulang undangan setelah masa berlaku berakhir.
          </p>
          <InvitationForm institutionId={detail.institution.id} institutionName={detail.institution.name} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Undangan tertunda</CardTitle>
          <CardDescription>Hanya undangan yang belum digunakan ditampilkan.</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow><TableHead>Email</TableHead><TableHead>Status</TableHead><TableHead>Berlaku hingga</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {detail.invitations.map((invitation) => (
                <TableRow key={invitation.id}>
                  <TableCell>{invitation.email}</TableCell>
                  <TableCell><StatusBadge status={invitation.status} /></TableCell>
                  <TableCell>{formatDate(invitation.expiresAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Admin instansi</CardTitle>
          <CardDescription>Menonaktifkan admin tidak menghapus akun atau data tenant.</CardDescription>
        </CardHeader>
        <CardContent>
          <MemberTable institutionId={detail.institution.id} members={detail.members} />
        </CardContent>
      </Card>
    </div>
  );
}
