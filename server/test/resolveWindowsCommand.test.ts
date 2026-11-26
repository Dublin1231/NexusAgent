import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildWindowsShellCommand,
  isWindowsBatchFile,
  resolveWindowsCommand,
} from '../../scripts/lib/resolveWindowsCommand.mjs';

test('多行 where 输出跳过无扩展名 sh 脚本并选取 .cmd', () => {
  const out = [
    'C:\\Users\\demo\\AppData\\Roaming\\npm\\codex',
    'C:\\Users\\demo\\AppData\\Roaming\\npm\\codex.cmd',
  ].join('\r\n');
  assert.equal(
    resolveWindowsCommand(out, '.COM;.EXE;.BAT;.CMD'),
    'C:\\Users\\demo\\AppData\\Roaming\\npm\\codex.cmd'
  );
});

test('同时存在 .cmd 与 .exe 时优先选取 .exe', () => {
  const out = [
    'C:\\tools\\agent',
    'C:\\tools\\agent.cmd',
    'C:\\tools\\agent.bat',
    'C:\\tools\\agent.exe',
  ].join('\n');
  assert.equal(
    resolveWindowsCommand(out, '.COM;.EXE;.BAT;.CMD'),
    'C:\\tools\\agent.exe'
  );
});

test('只有无扩展名或非 PATHEXT 行时返回 null', () => {
  const out = [
    'C:\\Users\\demo\\AppData\\Roaming\\npm\\codex',
    'C:\\Users\\demo\\AppData\\Roaming\\npm\\codex.sh',
  ].join('\n');
  assert.equal(resolveWindowsCommand(out, '.COM;.EXE;.BAT;.CMD'), null);
  assert.equal(resolveWindowsCommand('', '.COM;.EXE;.BAT;.CMD'), null);
});

test('大小写扩展名与 PATHEXT 匹配不区分大小写且保留原路径大小写', () => {
  const out = [
    'D:\\Bin\\Tool',
    'D:\\Bin\\Tool.CMD',
  ].join('\r\n');
  assert.equal(resolveWindowsCommand(out, '.exe;.cmd'), 'D:\\Bin\\Tool.CMD');

  const outExe = [
    'D:\\Bin\\Tool.bat',
    'D:\\Bin\\Tool.EXE',
  ].join('\r\n');
  assert.equal(resolveWindowsCommand(outExe, '.exe;.bat;.cmd'), 'D:\\Bin\\Tool.EXE');
});

test('路径含空格时正常解析并在拼接 shell 命令时加引号', () => {
  const out = [
    'C:\\Program Files\\My Agent\\cli',
    'C:\\Program Files\\My Agent\\cli.cmd',
  ].join('\r\n');
  const resolved = resolveWindowsCommand(out, '.EXE;.CMD');
  assert.equal(resolved, 'C:\\Program Files\\My Agent\\cli.cmd');
  assert.equal(isWindowsBatchFile(resolved!), true);
  assert.equal(
    buildWindowsShellCommand(resolved!, '--version'),
    '"C:\\Program Files\\My Agent\\cli.cmd" --version'
  );
});

test('无空格的 .cmd 路径拼接单个命令字符串且拒绝非法参数', () => {
  const cmdPath = 'C:\\Users\\demo\\AppData\\Roaming\\npm\\codex.cmd';
  assert.equal(buildWindowsShellCommand(cmdPath, '--help'), `${cmdPath} --help`);
  assert.throws(
    () => buildWindowsShellCommand(cmdPath, '--version & calc' as '--version'),
    /Unsupported probe flag/
  );
});
