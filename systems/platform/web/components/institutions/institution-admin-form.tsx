"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { createInstitutionAdmin } from "@/app/(management)/platform/actions";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { t } from "@/lib/i18n";

type InstitutionAdminFormProps = {
  institutionId: string;
  institutionName: string;
};

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function InstitutionAdminForm({
  institutionId,
  institutionName,
}: InstitutionAdminFormProps) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function submit(form: HTMLFormElement) {
    const formData = new FormData(form);
    const value = (name: string) => {
      const entry = formData.get(name);
      return typeof entry === "string" ? entry : "";
    };
    const displayName = value("displayName").trim();
    const email = value("email").trim();
    const password = value("password");

    if (!displayName) {
      setError("Nama wajib diisi.");
      return;
    }
    if (!emailPattern.test(email)) {
      setError("Email belum valid.");
      return;
    }
    if (password.length < 8 || password.length > 200) {
      setError("Kata sandi harus 8–200 karakter.");
      return;
    }

    formData.set("institutionId", institutionId);
    formData.set("displayName", displayName);
    formData.set("email", email);
    setError(null);
    startTransition(async () => {
      const result = await createInstitutionAdmin(formData);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      form.reset();
      setOpen(false);
      toast.success(`Admin ${institutionName} berhasil ditambahkan.`);
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (nextOpen) setError(null);
      }}
    >
      <DialogTrigger render={<Button />}>{t("ui.tambah-admin-instansi.4bc75576")}</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("ui.tambah-admin-instansi.4bc75576")}</DialogTitle>
          <DialogDescription>{t("ui.buat-akun-baru-agar-pemiliknya-d.9ab62557")}</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            submit(event.currentTarget);
          }}
        >
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="institution-admin-target">
                {t("ui.instansi.5bc3fcaa")}
              </FieldLabel>
              <p
                className="rounded-lg border bg-muted/50 px-2.5 py-1.5 font-medium"
                id="institution-admin-target"
              >
                {institutionName}
              </p>
              <FieldDescription>
                {t("ui.akun-akan-memperoleh-akses-admin.d9f0112d")}
              </FieldDescription>
            </Field>
            <Field data-invalid={Boolean(error)}>
              <FieldLabel htmlFor="institution-admin-name">{t("ui.nama.79d12c10")}</FieldLabel>
              <Input
                aria-invalid={Boolean(error)}
                autoComplete="name"
                id="institution-admin-name"
                maxLength={160}
                name="displayName"
                required
              />
            </Field>
            <Field data-invalid={Boolean(error)}>
              <FieldLabel htmlFor="institution-admin-email">{t("ui.email.84add5b2")}</FieldLabel>
              <Input
                aria-invalid={Boolean(error)}
                autoComplete="email"
                id="institution-admin-email"
                maxLength={254}
                name="email"
                required
                type="email"
              />
            </Field>
            <Field data-invalid={Boolean(error)}>
              <FieldLabel htmlFor="institution-admin-password">
                {t("ui.kata-sandi.cd868133")}
              </FieldLabel>
              <Input
                aria-describedby="institution-admin-password-help"
                aria-invalid={Boolean(error)}
                autoComplete="new-password"
                id="institution-admin-password"
                maxLength={200}
                minLength={8}
                name="password"
                required
                type="password"
              />
              <FieldDescription id="institution-admin-password-help">
                8–200 karakter. Sampaikan kata sandi ini kepada admin instansi.
              </FieldDescription>
            </Field>
            {error ? <FieldError>{error}</FieldError> : null}
            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline" />}>
                {t("ui.batal.1433539c")}
              </DialogClose>
              <Button disabled={isPending} type="submit">
                {isPending ? "Menyimpan..." : "Tambah admin"}
              </Button>
            </DialogFooter>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  );
}
