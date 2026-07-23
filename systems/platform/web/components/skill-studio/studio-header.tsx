"use client";

import { ArrowLeftIcon, MoreHorizontalIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export function StudioHeader({
  mode,
  basePath,
  pending,
  conflict,
  onSave,
}: {
  mode: "create" | "edit";
  basePath: string;
  dirty: boolean;
  pending: boolean;
  conflict: boolean;
  canSave: boolean;
  onSave: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="icon" render={<Link href={basePath} aria-label="Kembali" />}>
          <ArrowLeftIcon />
        </Button>
        <h1 className="text-lg font-semibold">
          {mode === "create" ? "Buat Skill Baru" : "Edit Skill"}
        </h1>
      </div>

      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label="Menu skill" />}>
          <MoreHorizontalIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={onSave} disabled={pending || conflict}>
            Simpan
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
