"use client";

import { unstable_rethrow } from "next/navigation";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { WorkspaceAgentInvariantError } from "@/lib/agents/workspace-agent-invariant";

export default function WorkspaceAgentError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  unstable_rethrow(error);

  const isInvariant = error instanceof WorkspaceAgentInvariantError;

  return (
    <div className="management-frame flex flex-col items-center justify-center gap-6 py-16">
      <Card className="max-w-lg">
        <CardHeader>
          <CardTitle>
            {isInvariant
              ? "Invariant agent workspace bermasalah"
              : "Gagal memuat agent"}
          </CardTitle>
          <CardDescription>
            {isInvariant
              ? `Workspace memiliki ${(error as WorkspaceAgentInvariantError).count} agent, harus tepat satu.`
              : error.message}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button onClick={reset}>Coba lagi</Button>
        </CardContent>
      </Card>
    </div>
  );
}
