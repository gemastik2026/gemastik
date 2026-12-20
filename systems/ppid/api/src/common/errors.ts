export class PpidHttpError extends Error {
  constructor(
    readonly status: number,
    readonly detail: unknown,
    readonly headers?: Record<string, string>,
  ) {
    super(typeof detail === "string" ? detail : "PPID request failed");
    this.name = "PpidHttpError";
  }
}
