import { platformSelectionAction } from "@/lib/api/platform-scrape-actions";
export async function POST(request: Request, { params }: { params: Promise<{ jobId: string }> }) {
  return platformSelectionAction(request as never, (await params).jobId);
}
