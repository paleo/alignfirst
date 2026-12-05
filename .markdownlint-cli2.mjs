// Compact delimiter rows: `| --- |`, `| :-- |`, `| --: |`, `| :-: |`.
const compactTableDelimiter = {
  names: ["compact-table-delimiter"],
  description: "Table delimiter cells use three characters",
  tags: ["table"],
  parser: "micromark",
  function: (params, onError) => {
    const walk = (tokens) => {
      const markers = tokens.filter((t) => t.type === "tableDelimiterMarker").length;
      for (const token of tokens) {
        if (token.type === "tableDelimiterFiller") {
          const wanted = "-".repeat(3 - markers);
          if (token.text !== wanted) {
            onError({
              lineNumber: token.startLine,
              detail: `Expected "${wanted}", found "${token.text}"`,
              range: [token.startColumn, token.text.length],
              fixInfo: {
                editColumn: token.startColumn,
                deleteCount: token.text.length,
                insertText: wanted,
              },
            });
          }
        }
        walk(token.children);
      }
    };
    walk(params.parsers.micromark.tokens);
  },
};

export default {
  globs: ["**/*.md"],
  gitignore: true,
  ignores: [
    ".agents/**",
    ".claude/skills/**",
    "**/CHANGELOG.md",
    ".changeset/**",
    "packages/*/templates/**",
    "migrations/**",
    "packages/docmap/test/fixtures/**",
    // Its `#` lines are comments that keep the heartbeat scratch empty.
    "**/heartbeat-scratch.md",
  ],
  config: {
    default: true,
    MD003: { style: "atx" },
    MD004: { style: "dash" },
    MD013: false,
    MD025: { front_matter_title: "" },
    // A skill's front matter `name` stands for its title.
    MD041: { front_matter_title: "^\\s*(title|name)\\s*[:=]" },
    // Collapsible sections in the READMEs.
    MD033: { allowed_elements: ["details", "summary"] },
    MD029: { style: "one_or_ordered" },
    MD035: { style: "---" },
    MD046: { style: "fenced" },
    MD048: { style: "backtick" },
    MD049: { style: "underscore" },
    MD050: { style: "asterisk" },
    MD060: { style: "compact" },
  },
  customRules: [compactTableDelimiter],
};
