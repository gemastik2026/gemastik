const protectedInputs = [
  /(^|\/)(\.github\/|CODEOWNERS$|AGENTS\.md$|package(-lock)?\.json$|\.npmrc$)/i,
  /(^|\/)(scripts|tests?|fixtures|mocks)\//i,
  /^docs\/quality\//i,
  /^docs\/evidence\/knowledge\/pilot-fixtures\.json$/i,
  /(^|\/)(models\.lock\.json|vite\.config\.[^/]+|next\.config\.[^/]+)$/i,
  /(^|\/)(\.gitignore$|\.gitattributes$|\.dockerignore$|\.?eslint|\.?prettier|\.?ruff|\.?sqlfluff|\.?hadolint|\.?coverage|\.?mypy|\.?pyright|tsconfig|jsconfig|vitest\.|pyproject\.toml$)/i,
  /(^|\/)(requirements.*\.(in|lock|txt)$|[^/]*Dockerfile[^/]*$|compose[^/]*\.ya?ml$)/i,
  /(?:baseline|suppression|\.test\.|\.spec\.)/i,
];

export function isProtectedQualityInput(path) {
  return protectedInputs.some((pattern) => pattern.test(path));
}
