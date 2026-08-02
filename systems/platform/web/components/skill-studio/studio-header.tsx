"use client";

import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";

export function StudioHeader({
  basePath,
}: {
  basePath: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="icon" render={<Link href={basePath} aria-label="Kembali" />}>
          <ArrowLeftIcon />
        </Button>
        <h1 className="text-lg font-semibold">
          Skill Studio
        </h1>
      </div>
    </div>
  );
}
