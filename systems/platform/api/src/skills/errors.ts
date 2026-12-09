export class SkillPackageError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly path: string | null = null,
  ) {
    super(message);
    this.name = "SkillPackageError";
  }
}
