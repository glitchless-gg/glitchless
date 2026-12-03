#!/usr/bin/env node
// A stand-in for the Claude Code CLI in tests. `--version` answers; `-p` reads one stream-json user message from
// stdin, writes its arguments, folder and message to FAKE_CLAUDE_LOG, and prints stream-json lines ending in a result
// whose structured output is FAKE_CLAUDE_ANSWER, or an error result when FAKE_CLAUDE_ERROR is set.
import fs from 'node:fs';

const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('9.9.9 (Claude Code)');
  process.exit(0);
}
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  fs.writeFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ args, cwd: process.cwd(), files: fs.readdirSync('.'), input: JSON.parse(input) }));
  console.log(JSON.stringify({ type: 'system', subtype: 'init', model: args[args.indexOf('--model') + 1], tools: [] }));
  if (process.env.FAKE_CLAUDE_ERROR) console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: process.env.FAKE_CLAUDE_ERROR }));
  else console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, structured_output: JSON.parse(process.env.FAKE_CLAUDE_ANSWER) }));
});
