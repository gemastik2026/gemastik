import { apiServerFetch } from "@/lib/api/server-request";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ skillId: string }> },
) {
  const { skillId } = await params;
  const response = await apiServerFetch(`/api/platform/skills/${skillId}/download`);
  if (!response.ok) return new Response("Skill tidak ditemukan.", { status: response.status });
  return new Response(response.body, {
    headers: {
      "Content-Type": response.headers.get("content-type") ?? "application/zip",
      "Content-Disposition": response.headers.get("content-disposition") ?? "attachment",
    },
  });
}
