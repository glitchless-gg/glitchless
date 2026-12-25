// Takes a turn in this computer's job queue before a heavy job, where there is one: a command called heavy-jobs in
// ~/.local/bin, which runs `heavy-jobs <lane> <command…>` once there's room. Anywhere else (CI, most computers) the job
// just runs.
//   node scripts/turn.mjs tests npm run test:all      run a command in a turn
//   await takeTurn('unreal')                          at the top of a script: the script itself runs in a turn
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const queue = path.join(os.homedir(), '.local/bin/heavy-jobs');
const noQueue = () => Boolean(process.env.HEAVY_JOBS_HELD || process.env.CI) || !fs.existsSync(queue);

// Runs the command with this process's output and the signals sent here. → its exit code, never 0 once it was told to stop
export function run(command, args) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: 'inherit' });
    let stopped;
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      process.on(sig, () => {
        stopped = sig;
        // Ctrl-C in a terminal reaches the command by itself.
        if (sig !== 'SIGINT' || !process.stdin.isTTY) child.kill(sig);
      });
    }
    child.on('error', (err) => {
      console.error(`${command}: ${err.message}`);
      resolve(127);
    });
    child.on('exit', (code, signal) => resolve(code || (signal || stopped ? 128 + os.constants.signals[signal || stopped] : 0)));
  });
}
const become = async (command, args) => process.exit(await run(command, args));

export async function takeTurn(lane) {
  if (noQueue()) return;
  await become(queue, [lane, process.execPath, ...process.execArgv, ...process.argv.slice(1)]);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [lane, ...command] = process.argv.slice(2);
  if (noQueue()) await become(command[0], command.slice(1));
  else await become(queue, [lane, ...command]);
}
