import { describe, expect, it } from "vitest";
import { extractMetadata, type Metadata, splitBody, stripFrontmatter } from "../src/parser.js";

const UNTERMINATED = "Unterminated frontmatter";
const INVALID_SKIP = "Invalid skip_size_check: expected true";

const EMPTY: Metadata = {
  title: undefined,
  summary: undefined,
  readWhen: [],
  skipSizeCheck: false,
  lines: { summary: undefined, readWhen: [] },
  error: undefined,
};

type ContentCase = [name: string, content: string, expected: Partial<Metadata>];
type FrontmatterCase = [name: string, lines: string[], expected: Partial<Metadata>];

function withFrontmatter(lines: string[]) {
  return ["---", ...lines, "---", "", "# Heading", ""].join("\n");
}

describe("extractMetadata: delimiters", () => {
  it.each<ContentCase>([
    ["an empty content has no frontmatter", "", {}],
    ["a content without the opening marker has no frontmatter", "title: X\n---\n", {}],
    ["a blank line before the opening marker disables it", "\n---\ntitle: X\n---\n", {}],
    ["a space before the opening marker disables it", " ---\ntitle: X\n---\n", {}],
    ["a byte order mark before the opening marker disables it", "\uFEFF---\ntitle: X\n---\n", {}],
    ["a lone opening marker is unterminated", "---", { error: UNTERMINATED }],
    ["an opening marker and its line end are unterminated", "---\n", { error: UNTERMINATED }],
    [
      "an unterminated frontmatter reports none of its keys",
      "---\ntitle: X\nsummary: S\nskip_size_check: no\nread_when:\n- a\n",
      { error: UNTERMINATED },
    ],
    ["a CR alone ends no line", "---\rtitle: X\r---\r", { error: UNTERMINATED }],
    ["a frontmatter may be empty", "---\n---\n", {}],
    ["a frontmatter may hold only a blank line", "---\n\n---\n", {}],
    ["the closing marker may end the content", "---\ntitle: X\n---", { title: "X" }],
    [
      "an indented marker does not close the frontmatter",
      "---\ntitle: X\n ---\nBody\n",
      { error: UNTERMINATED },
    ],
    [
      "an indented marker has no effect inside the frontmatter",
      "---\ntitle: X\n ---\nsummary: S\n---\n",
      { title: "X", summary: "S", lines: { summary: 4, readWhen: [] } },
    ],
    [
      "a fourth dash still closes the frontmatter",
      "---\ntitle: X\n----\ntitle: Y\n---\n",
      { title: "X" },
    ],
    [
      "text after the closing marker still closes the frontmatter",
      "---\ntitle: X\n---: y\ntitle: Y\n---\n",
      { title: "X" },
    ],
    [
      "a later marker in the body has no effect",
      "---\ntitle: X\n---\nBody\n---\ntitle: Y\n---\n",
      { title: "X" },
    ],
  ])("%s", expectMetadataOfContent);
});

describe("extractMetadata: keys", () => {
  it.each<FrontmatterCase>([
    [
      "reports the four known keys together",
      ["title: X", "summary: S", "skip_size_check: true", "read_when:", "- a"],
      {
        title: "X",
        summary: "S",
        skipSizeCheck: true,
        readWhen: ["a"],
        lines: { summary: 3, readWhen: [6] },
      },
    ],
    ["ignores an unknown key", ["author: X"], {}],
    [
      "ignores a known key in another case",
      ["Title: X", "SUMMARY: S", "Read_when:", "- a", "Skip_size_check: no"],
      {},
    ],
    ["ignores a quoted key", ['"title": X'], {}],
    ["ignores an empty key", [": X"], {}],
    ["ignores a key without a colon", ["title"], {}],
    ["ignores a key in a comment", ["# title: X"], {}],
    ["ignores a key after a dash", ["- title: X"], {}],
    ["accepts a space before the colon", ["title : X"], { title: "X" }],
    ["accepts a value directly after the colon", ["title:X"], { title: "X" }],
    ["ignores whitespace around the key and the value", ["\t title:\t X \t"], { title: "X" }],
    ["keeps a colon inside the value", ["title: A: B"], { title: "A: B" }],
    ["keeps a comment inside the value", ["title: X # note"], { title: "X # note" }],
    [
      "takes the title nested under another key for the title of the document",
      ["title: X", "meta:", "  title: Y"],
      { title: "Y" },
    ],
  ])("%s", expectMetadataOfFrontmatter);
});

describe("extractMetadata: title and summary", () => {
  it.each<FrontmatterCase>([
    [
      "gives an empty string for an empty value",
      ["title:", "summary:"],
      { title: "", summary: "", lines: { summary: 3, readWhen: [] } },
    ],
    ["keeps the last title", ["title: X", "title: Y"], { title: "Y" }],
    ["keeps the last title even when it is empty", ["title: X", "title:"], { title: "" }],
    [
      "keeps the last summary with its line",
      ["summary: S", "title: X", "summary: T"],
      { title: "X", summary: "T", lines: { summary: 4, readWhen: [] } },
    ],
    [
      "gives the block marker of a literal summary",
      ["summary: |", "  first", "  second"],
      { summary: "|", lines: { summary: 2, readWhen: [] } },
    ],
    [
      "gives the block marker of a folded summary",
      ["summary: >-", "  first"],
      { summary: ">-", lines: { summary: 2, readWhen: [] } },
    ],
    [
      "reads a continuation line that looks like a key as this key",
      ["summary: |", "  title: X", "  text"],
      { title: "X", summary: "|", lines: { summary: 2, readWhen: [] } },
    ],
    [
      "gives only the first line of a quoted value on two lines",
      ['summary: "first', '  second"'],
      { summary: "first", lines: { summary: 2, readWhen: [] } },
    ],
  ])("%s", expectMetadataOfFrontmatter);

  it.each([
    ["double quotes", '"X"', "X"],
    ["single quotes", "'X'", "X"],
    ["mismatched quotes", "\"X'", "X"],
    ["an opening quote alone", '"X', "X"],
    ["a closing quote alone", 'X"', "X"],
    ["one level of doubled quotes", '""X""', '"X"'],
    ["the closing quote of a quoted last word", "rock 'n'", "rock 'n"],
    ["the opening quote before a comment", '"X" # note', 'X" # note'],
    ["a value made of one quote", '"', ""],
    ["a value made of two quotes", '""', ""],
    ["the quotes, not the whitespace inside them", '" X "', " X "],
  ])("removes from a title and a summary %s", (_name, written, expected) => {
    const content = withFrontmatter([`title: ${written}`, `summary: ${written}`]);
    expect(extractMetadata(content)).toMatchObject({ title: expected, summary: expected });
  });
});

describe("extractMetadata: read_when", () => {
  it.each<FrontmatterCase>([
    [
      "accepts items with and without indentation",
      ["read_when:", "- a", "  - b", "\t- c"],
      { readWhen: ["a", "b", "c"], lines: { summary: undefined, readWhen: [3, 4, 5] } },
    ],
    [
      "ignores whitespace around the text of an item",
      ["read_when:", "-   a  "],
      { readWhen: ["a"], lines: { summary: undefined, readWhen: [3] } },
    ],
    ["ignores a list on one line", ["read_when: [a, b]"], {}],
    [
      "reports the items below a list on one line",
      ["read_when: [a, b]", "- c"],
      { readWhen: ["c"], lines: { summary: undefined, readWhen: [3] } },
    ],
    [
      "keeps the quotes and the comment of an item",
      ["read_when:", '- "a"', "- 'b'", "- c # note"],
      {
        readWhen: ['"a"', "'b'", "c # note"],
        lines: { summary: undefined, readWhen: [3, 4, 5] },
      },
    ],
    [
      "keeps an item that looks like a key, without reading the key",
      ["title: X", "read_when:", "- title: Y", "- b"],
      {
        title: "X",
        readWhen: ["title: Y", "b"],
        lines: { summary: undefined, readWhen: [4, 5] },
      },
    ],
    [
      "keeps the second dash of an item",
      ["read_when:", "- - a"],
      { readWhen: ["- a"], lines: { summary: undefined, readWhen: [3] } },
    ],
    [
      "skips empty items",
      ["read_when:", "- a", "-", "- ", "- b"],
      { readWhen: ["a", "b"], lines: { summary: undefined, readWhen: [3, 6] } },
    ],
    [
      "skips other bullets, and a dash without a space",
      ["read_when:", "* a", "+ b", "-c", "-\td", "- e"],
      { readWhen: ["e"], lines: { summary: undefined, readWhen: [7] } },
    ],
    [
      "goes on after a blank line, a comment and a line of text",
      ["read_when:", "", "- a", "", "# note", "  text", "- b"],
      { readWhen: ["a", "b"], lines: { summary: undefined, readWhen: [4, 8] } },
    ],
    [
      "ends at another known key",
      ["read_when:", "- a", "title: X", "- b"],
      { title: "X", readWhen: ["a"], lines: { summary: undefined, readWhen: [3] } },
    ],
    [
      "ends at an unknown key, after which a dashed key is no item and no known key",
      ["read_when:", "- a", "author: X", "- title: Y"],
      { readWhen: ["a"], lines: { summary: undefined, readWhen: [3] } },
    ],
    [
      "ends at a comment that contains a colon",
      ["read_when:", "- a", "# note: x", "- b"],
      { readWhen: ["a"], lines: { summary: undefined, readWhen: [3] } },
    ],
    [
      "ends at another bullet whose text contains a colon",
      ["read_when:", "- a", "* b: x", "- c"],
      { readWhen: ["a"], lines: { summary: undefined, readWhen: [3] } },
    ],
    [
      "ends at an indented line that contains a colon",
      ["read_when:", "- a", "  more: x", "- b"],
      { readWhen: ["a"], lines: { summary: undefined, readWhen: [3] } },
    ],
    [
      "adds the items of a repeated key",
      ["read_when:", "- a", "title: X", "read_when:", "- b"],
      { title: "X", readWhen: ["a", "b"], lines: { summary: undefined, readWhen: [3, 6] } },
    ],
    [
      "keeps the items when the repeated key has none",
      ["read_when:", "- a", "read_when: []"],
      { readWhen: ["a"], lines: { summary: undefined, readWhen: [3] } },
    ],
    [
      "ignores the items above the key",
      ["- a", "read_when:", "- b"],
      { readWhen: ["b"], lines: { summary: undefined, readWhen: [4] } },
    ],
    [
      "accepts a list nested under another key",
      ["meta:", "  read_when:", "    - a"],
      { readWhen: ["a"], lines: { summary: undefined, readWhen: [4] } },
    ],
  ])("%s", expectMetadataOfFrontmatter);
});

describe("extractMetadata: skip_size_check", () => {
  it("accepts true", () => {
    expectMetadataOfFrontmatter("", ["skip_size_check: true"], { skipSizeCheck: true });
  });

  it.each(["false", "", "True", "yes", '"true"', "'true'", "true # note"])(
    "rejects the value <%s>",
    (value) => {
      expectMetadataOfFrontmatter("", [`skip_size_check: ${value}`], { error: INVALID_SKIP });
    },
  );

  it.each<FrontmatterCase>([
    [
      "reports the other metadata beside the error",
      ["title: X", "skip_size_check: no", "summary: S", "read_when:", "- a"],
      {
        title: "X",
        summary: "S",
        readWhen: ["a"],
        lines: { summary: 4, readWhen: [6] },
        error: INVALID_SKIP,
      },
    ],
    [
      "clears the flag when an invalid entry follows a valid one",
      ["skip_size_check: true", "skip_size_check: false"],
      { error: INVALID_SKIP },
    ],
    [
      "sets the flag and keeps the error when a valid entry follows an invalid one",
      ["skip_size_check: false", "skip_size_check: true"],
      { skipSizeCheck: true, error: INVALID_SKIP },
    ],
  ])("%s", expectMetadataOfFrontmatter);
});

describe("extractMetadata: text after the opening marker", () => {
  it.each<ContentCase>([
    [
      "CRLF line ends give the same metadata, one line too far",
      "---\r\ntitle: X\r\nsummary: S\r\nread_when:\r\n- a\r\n- b\r\n---\r\n",
      { title: "X", summary: "S", readWhen: ["a", "b"], lines: { summary: 4, readWhen: [6, 7] } },
    ],
    [
      "a space shifts the lines by one",
      "--- \nsummary: S\n---\n",
      { summary: "S", lines: { summary: 3, readWhen: [] } },
    ],
    [
      "a fourth dash shifts the lines by one",
      "----\nsummary: S\n---\n",
      { summary: "S", lines: { summary: 3, readWhen: [] } },
    ],
    [
      "a longer text shifts the lines by one too",
      "--- some text\nsummary: S\nread_when:\n- a\n---\n",
      { summary: "S", readWhen: ["a"], lines: { summary: 3, readWhen: [5] } },
    ],
    [
      "a key after a space is read, on line 2",
      "--- summary: S\n---\n",
      { summary: "S", lines: { summary: 2, readWhen: [] } },
    ],
    ["a key after any other single character is read", "---_title: X\n---\n", { title: "X" }],
    ["a key directly after the marker loses its first character", "---title: X\n---\n", {}],
    [
      "a list may start on the line of the marker",
      "--- read_when:\n- a\n---\n",
      { readWhen: ["a"], lines: { summary: undefined, readWhen: [3] } },
    ],
  ])("%s", expectMetadataOfContent);
});

describe("splitBody", () => {
  it.each([
    ["an empty content", ""],
    ["a content without a frontmatter", "\n\n# Heading\n"],
    ["a content whose marker is not on the first line", "\n---\ntitle: X\n---\nBody\n"],
    ["an unterminated frontmatter", "---\ntitle: X\n\nBody\n"],
    ["a frontmatter with an indented closing marker", "---\ntitle: X\n ---\nBody\n"],
  ])("gives the whole content from line 1 for %s", (_name, content) => {
    expect(splitBody(content)).toEqual({ text: content, firstLine: 1 });
  });

  it.each([
    [
      "starts at the line end of the closing marker",
      "---\ntitle: X\n---\n\nBody\n",
      "\n\nBody\n",
      3,
    ],
    ["starts at a CRLF line end too", "---\r\ntitle: X\r\n---\r\nBody\r\n", "\r\nBody\r\n", 3],
    ["is empty when the closing marker ends the content", "---\ntitle: X\n---", "", 3],
    ["follows an empty frontmatter", "---\n---\nBody\n", "\nBody\n", 2],
    ["keeps the text after the closing marker", "---\ntitle: X\n---foo\nBody\n", "foo\nBody\n", 3],
    ["keeps the fourth dash of the closing marker", "---\ntitle: X\n----\nBody\n", "-\nBody\n", 3],
    [
      "has its actual line despite text after the opening marker",
      "--- some text\ntitle: X\n---\nBody\n",
      "\nBody\n",
      3,
    ],
    ["keeps a later marker", "---\ntitle: X\n---\nBody\n---\nEnd\n", "\nBody\n---\nEnd\n", 3],
  ])("%s", (_name, content, text, firstLine) => {
    expect(splitBody(content)).toEqual({ text, firstLine });
  });
});

describe("stripFrontmatter", () => {
  it.each([
    ["no frontmatter", "\n\n# Heading\n"],
    ["an unterminated frontmatter", "---\ntitle: X\n\nBody\n"],
  ])("returns the content unchanged with %s", (_name, content) => {
    expect(stripFrontmatter(content)).toBe(content);
  });

  it.each([
    ["removes the leading blank lines and keeps the end", "\n\n\nBody\n\n", "Body\n\n"],
    ["keeps the leading CRLF line ends", "\r\n\r\nBody\r\n", "\r\n\r\nBody\r\n"],
    ["stops at the first CR", "\n\r\nBody\n", "\r\nBody\n"],
    ["keeps a line of spaces and what follows it", "\n\n   \n\nBody\n", "   \n\nBody\n"],
    ["keeps the indentation of the first line", "\n  Body\n", "  Body\n"],
    ["removes nothing after a space on the closing marker", " \n\nBody\n", " \n\nBody\n"],
    ["removes nothing after text on the closing marker", "foo\n\nBody\n", "foo\n\nBody\n"],
    ["gives an empty string for a body of blank lines", "\n\n\n", ""],
    ["gives an empty string without a body", "", ""],
  ])("%s", (_name, afterMarker, expected) => {
    expect(stripFrontmatter(`---\ntitle: X\n---${afterMarker}`)).toBe(expected);
  });
});

function expectMetadataOfFrontmatter(name: string, lines: string[], expected: Partial<Metadata>) {
  expectMetadataOfContent(name, withFrontmatter(lines), expected);
}

function expectMetadataOfContent(_name: string, content: string, expected: Partial<Metadata>) {
  expect(extractMetadata(content)).toEqual({ ...EMPTY, ...expected });
}
