"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { resolveAgentRedirectAction } from "./actions";

export function RedirectAgent({
  institutionSlug,
}: {
  institutionSlug: string;
}) {
  const router = useRouter();

  useEffect(() => {
    resolveAgentRedirectAction(institutionSlug).then((agentId) => {
      router.replace(`/workspace/${institutionSlug}/agent/${agentId}`);
    });
  }, [institutionSlug, router]);

  return null;
}
