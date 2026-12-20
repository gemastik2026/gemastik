export type ManagementFailureStatus =
  "validation" | "conflict" | "blocked" | "unavailable" | "unknown";

export type ManagementActionResult<T = undefined> =
  | { status: "success"; message: string; data: T }
  | {
      status: ManagementFailureStatus;
      message: string;
      fieldErrors?: Record<string, string[]> | undefined;
      recoveryHref?: string | undefined;
    };

export function managementSuccess<T>(message: string, data: T): ManagementActionResult<T> {
  return { status: "success", message, data };
}

export function managementFailure(
  status: ManagementFailureStatus,
  message: string,
  details: Pick<
    Extract<ManagementActionResult, { status: ManagementFailureStatus }>,
    "fieldErrors" | "recoveryHref"
  > = {},
): ManagementActionResult<never> {
  return { status, message, ...details };
}
