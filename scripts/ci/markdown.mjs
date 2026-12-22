export function markdownPolicy(path) {
  if (!/\.(?:md|mdx|markdown|mdown|mkd|mkdn|mkdown|mdwn|mdtxt|mdtext|rmd|qmd)$/i.test(path))
    return null;
  if (path === "README.md" || path === "AGENTS.md") return "root";
  return /^(?:plans|evidence)\//.test(path) ? "local" : "forbidden";
}
