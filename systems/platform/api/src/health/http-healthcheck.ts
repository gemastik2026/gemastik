export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export type HealthcheckResult = {
  exitCode: number;
  message?: string;
};

export type HttpHealthcheckOptions = {
  fetchImpl?: FetchLike;
  timeoutMs?: number;
};

export async function checkHttpHealth(
  url: string,
  options: HttpHealthcheckOptions = {},
): Promise<HealthcheckResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 4_000;
  try {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) {
      return { exitCode: 1, message: `Healthcheck failed: HTTP ${String(response.status)}` };
    }
    return { exitCode: 0 };
  } catch (error) {
    return {
      exitCode: 1,
      message: `Healthcheck failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
