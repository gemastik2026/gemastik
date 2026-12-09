import { apiServerFetch } from "@/lib/api/server-request";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ skillId: string; fileId: string }> },
) {
  const { skillId, fileId } = await params;
  const response = await apiServerFetch(
    `/api/platform/skills/${skillId}/files/${fileId}/download`,
  );
  if (!response.ok) return new Response("File tidak ditemukan.", { status: response.status });
  return new Response(response.body, {
    headers: {
      "Content-Type": response.headers.get("content-type") ?? "application/octet-stream",
      "Content-Disposition": response.headers.get("content-disposition") ?? "attachment",
    },
  });
}
