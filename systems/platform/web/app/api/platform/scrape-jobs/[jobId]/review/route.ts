import { platformReviewAction } from "@/lib/api/platform-scrape-actions";
export async function POST(request: Request, { params }: { params: Promise<{ jobId: string }> }) {
  return platformReviewAction(request as never, (await params).jobId);
}
