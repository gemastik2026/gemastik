export function markdownPolicy(path: string): "root" | "forbidden" | null {
  if (!/\.(?:md|mdx|markdown|mdown|mkd|mkdn|mkdown|mdwn|mdtxt|mdtext|rmd|qmd)$/i.test(path))
    return null;
  return path === "README.md" || path === "AGENTS.md" ? "root" : "forbidden";
}
