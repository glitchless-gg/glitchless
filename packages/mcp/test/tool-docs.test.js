// The docs that list the MCP tools agree with the tools the server registers (context.js toolList): the hosted
// server's table in docs/remote-mcp.md, every tool in this package's README, and the counts the directory
// submissions quote. Adding, removing or renaming a tool fails here until each of those says so.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

await import('../src/hosted-tools.js');
await import('../src/tools/playtest.js');
await import('../src/tools/deck.js');
const { toolList } = await import('../src/context.js');

const read = (p) => fs.readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8');
const tableNames = (text) => [...text.matchAll(/^\| `(glitchless_[a-z_]+)` \|/gm)].map((m) => m[1]).sort();
const names = (list) => list.map((t) => t.name).sort();
const fix = (doc) => `${doc} lists the tools; update it with the change (one row per tool)`;

test("docs/remote-mcp.md's table is the hosted server's tools", () => {
  assert.deepEqual(tableNames(read('docs/remote-mcp.md')), names(toolList({ remote: true })), fix('docs/remote-mcp.md'));
});

test("packages/mcp/README.md's table is every tool, stdio's own included", () => {
  assert.deepEqual(tableNames(read('packages/mcp/README.md')), names(toolList()), fix('packages/mcp/README.md'));
});

test('docs/directory-submissions.md quotes the hosted counts', () => {
  const doc = read('docs/directory-submissions.md');
  const hosted = toolList({ remote: true });
  const writes = hosted.filter((t) => !t.annotations.readOnlyHint).length;
  const readScope = toolList({ remote: true, scopes: ['read'] }).length;
  const say = 'docs/directory-submissions.md quotes how many tools the hosted server has';
  assert.match(doc, new RegExp(`OAuth 2\\.1 sign-in, ${hosted.length} tools`), say);
  assert.match(doc, new RegExp(`Both: ${hosted.length - writes} read-only tools; ${writes} that write`), say);
  assert.match(doc, new RegExp(`only \`read\`[^.]*\\(${readScope} tools\\)`), say);
});
