import type { z } from "zod";
import { apiServerRequest, type ApiResponse, type ApiServerRequestInit } from "./server-request";

export async function apiServerRequestData<T>(
  path: string,
  schema: z.ZodType<T>,
  init?: ApiServerRequestInit,
): Promise<ApiResponse<T>> {
  const result =
    init === undefined ? await apiServerRequest(path) : await apiServerRequest(path, init);
  if (!result.ok || result.data === null || result.data === undefined) {
    return { ...result, data: null };
  }
  return { ...result, data: schema.parse(result.data) };
}
