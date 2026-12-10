import { UnprocessableEntityException, type ValidationError } from "@nestjs/common";

type DetailEntry = {
  type: string;
  loc: Array<string | number>;
  msg: string;
};

function flatten(error: ValidationError, path: Array<string | number>): DetailEntry[] {
  const location = [...path, error.property];
  const own = Object.values(error.constraints ?? {}).map((message) => ({
    type: "value_error",
    loc: ["body", ...location] as Array<string | number>,
    msg: message,
  }));
  return [...own, ...(error.children ?? []).flatMap((child) => flatten(child, location))];
}

export function validationExceptionFactory(errors: ValidationError[]) {
  if (errors.length === 0) {
    return new UnprocessableEntityException({ detail: [] });
  }
  return new UnprocessableEntityException({
    detail: errors.flatMap((error) => flatten(error, [])),
  });
}
