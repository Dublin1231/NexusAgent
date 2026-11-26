/**
 * VR-205 test fixture: spawns a multi-level Windows child process tree
 * (node -> cmd.exe -> node -> ping -t 127.0.0.1) that stays alive until killed.
 */
import { spawn } from 'node:child_process';

if (process.argv.includes('--leaf')) {
  const ping = spawn('ping', ['-t', '127.0.0.1'], {
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  console.log(JSON.stringify({ role: 'leaf-node', pid: process.pid, ppid: process.ppid, pingPid: ping.pid }));
  setInterval(() => {}, 10000);
} else {
  const leafScript = process.argv[1];
  const nodeExe = process.execPath;
  const cmdLine = `"${nodeExe}" "${leafScript}" --leaf`;
  const cmdChild = spawn('cmd.exe', ['/d', '/s', '/c', `"${cmdLine}"`], {
    shell: false,
    windowsVerbatimArguments: true,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  console.log(JSON.stringify({ role: 'root-node', pid: process.pid, cmdPid: cmdChild.pid }));

  cmdChild.stdout.on('data', (chunk) => {
    process.stdout.write(chunk);
  });
  cmdChild.stderr.on('data', (chunk) => {
    process.stderr.write(chunk);
  });

  setInterval(() => {}, 10000);
}
