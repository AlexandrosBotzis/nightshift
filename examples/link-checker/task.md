Build a Node.js + TypeScript CLI, `mdlinks`, that checks a Markdown file for broken relative links.

- `npx tsx src/cli.ts <file.md>` prints each relative link target that does not exist on disk, one per line, and exits 1 if any are broken, 0 otherwise.
- Ignore http(s) and mailto links and pure #anchors. Strip `#anchor` suffixes before checking.
- Resolve links relative to the Markdown file's directory.
- Include package.json (with "test" script using node --test via tsx), tsconfig.json, and unit tests covering the rules above.
