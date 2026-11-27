import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const argv = process.argv.slice(2);
const value = (name) => {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
};

const pidLog = value('--pid-log');
if (pidLog) fs.appendFileSync(pidLog, `${process.pid}\n`);

const envDump = value('--env-dump');
if (envDump) fs.writeFileSync(envDump, JSON.stringify(process.env));

const role = value('--role') ?? 'root';

function spawnSelf(nextRole) {
  spawn(process.execPath, [SELF, '--role', nextRole, '--pid-log', pidLog, '--hold'], {
    stdio: 'ignore',
    env: process.env,
  });
}

if (role === 'root' && argv.includes('--tree')) {
  spawnSelf('child');
  // 中间包装进程派生孙进程后立即退出，制造 PPID 断链（VR-205 场景）。
  const wrapper = [
    'const {spawn}=require("node:child_process");',
    // detached：中间包装进程退出后孙进程仍存活，制造真实的 PPID 断链（仍在 procguard 的 Job 内）。
    'spawn(process.execPath,[process.argv[1],"--role","orphan","--pid-log",process.argv[2],"--hold"],{stdio:"ignore",env:process.env,detached:true}).unref();',
    'setTimeout(()=>process.exit(0),150);',
  ].join('');
  spawn(process.execPath, ['-e', wrapper, SELF, pidLog], { stdio: 'ignore', env: process.env });
} else if (role === 'child') {
  spawnSelf('grandchild');
}

const exitCode = value('--exit-code');
if (exitCode !== undefined) {
  process.exit(Number(exitCode));
}

if (argv.includes('--hold')) {
  if (argv.includes('--stdin-interrupt')) {
    process.stdin.resume();
    process.stdin.on('data', (chunk) => {
      if (String(chunk).includes('interrupt')) process.exit(0);
    });
  }
  setInterval(() => {}, 1000);
}
