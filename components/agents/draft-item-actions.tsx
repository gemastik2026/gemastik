"use client";

import { ArrowDown, ArrowUp, Copy, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useState } from "react";

export function DraftItemActions({ kind, label, first, last, configured, onUp, onDown, onDuplicate, onDelete }: {
  kind: "keahlian" | "field" | "skenario";
  label: string;
  first: boolean;
  last: boolean;
  configured: boolean;
  onUp: () => void;
  onDown: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const remove = () => configured ? setConfirming(true) : onDelete();
  return <div className="flex flex-wrap gap-2" aria-label={`Tindakan ${kind} ${label}`}>
    <Button type="button" size="icon" variant="outline" aria-label={`Naikkan ${kind} ${label}`} disabled={first} onClick={onUp}><ArrowUp aria-hidden="true" /></Button>
    <Button type="button" size="icon" variant="outline" aria-label={`Turunkan ${kind} ${label}`} disabled={last} onClick={onDown}><ArrowDown aria-hidden="true" /></Button>
    <Button type="button" variant="outline" aria-label={`Duplikasi ${kind} ${label}`} onClick={onDuplicate}><Copy aria-hidden="true" />Duplikasi</Button>
    <Button type="button" variant="destructive" aria-label={`Hapus ${kind} ${label}`} onClick={remove}><Trash2 aria-hidden="true" />Hapus</Button>
    <AlertDialog open={confirming} onOpenChange={setConfirming}>
      <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{`Hapus ${kind} ${label}?`}</AlertDialogTitle><AlertDialogDescription>Item ini berisi konfigurasi draft. Penghapusan baru tersimpan setelah tombol Simpan draft dijalankan.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Batal</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => { onDelete(); setConfirming(false); }}>Konfirmasi hapus</AlertDialogAction></AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
  </div>;
}
