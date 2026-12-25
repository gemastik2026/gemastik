export function stringifyJson(
  value: unknown,
  spaceOrReplacer?: number | null,
  space?: number,
): string {
  if (typeof spaceOrReplacer === "number") return JSON.stringify(value, null, spaceOrReplacer);
  if (spaceOrReplacer === null && space !== undefined) return JSON.stringify(value, null, space);
  return JSON.stringify(value);
}
