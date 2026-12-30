"use client";

import Button from "@atlaskit/button/default/button";
import { useRouter } from "next/navigation";
import { useTransition } from "react";

export function RetryAction({ label = "Coba lagi" }: { label?: string | undefined }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      type="button"
      isDisabled={pending}
      isLoading={pending}
      onClick={() => {
        startTransition(() => {
          router.refresh();
        });
      }}
    >
      {label}
    </Button>
  );
}
