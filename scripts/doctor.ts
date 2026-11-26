/**
 * BE-102：环境自检。用法：npm run doctor
 * 必需项（Node / Git / 数据目录 / 端口）不通过时退出码为 1；codex / claude 缺失只给警告。
 */
import 'dotenv/config';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { resolveDataDir } from '../server/config';

type Status = 'ok' | 'warn' | 'fail';
interface Row { item: string; status: Status; detail: string; fix?: string }

const MIN_NODE: [number, number] = [22, 0];
const MIN_GIT: [number, number] = [2, 38];
const isWin = process.platform === 'win32';

function parseVersion(text: string): [number, number, number] | null {
  const m = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(text);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}

function atLeast(v: [number, number, number], min: [number, number]): boolean {
  return v[0] > min[0] || (v[0] === min[0] && v[1] >= min[1]);
}

type DoctorCmd = 'git' | 'codex' | 'claude';

/** Windows 上 codex/claude 多为 .cmd shim，需经 shell 以单字符串执行（避免 Node DEP0190）；参数固定，不含用户输入 */
function runVersion(cmd: DoctorCmd): string | null {
  const r = isWin
    ? spawnSync(`${cmd} --version`, { encoding: 'utf8', timeout: 10_000, shell: true, windowsHide: true })
    : spawnSync(cmd, ['--version'], { encoding: 'utf8', timeout: 10_000, shell: false, windowsHide: true });
  if (r.error || r.status !== 0) return null;
  return `${r.stdout || ''}${r.stderr || ''}`.trim();
}

function checkNode(): Row {
  const v = parseVersion(process.versions.node)!;
  return atLeast(v, MIN_NODE)
    ? { item: 'Node.js', status: 'ok', detail: `v${process.versions.node}` }
    : { item: 'Node.js', status: 'fail', detail: `v${process.versions.node}`, fix: `升级到 Node ${MIN_NODE.join('.')} 或更高版本` };
}

function checkGit(): Row {
  const out = runVersion('git');
  if (!out) return { item: 'Git', status: 'fail', detail: '未找到', fix: '安装 Git 2.38+ 并加入 PATH' };
  const v = parseVersion(out);
  if (!v || !atLeast(v, MIN_GIT)) {
    return { item: 'Git', status: 'fail', detail: out, fix: `升级到 Git ${MIN_GIT.join('.')}+（worktree 相关能力需要）` };
  }
  return { item: 'Git', status: 'ok', detail: out };
}

function checkAgent(name: string, cmd: DoctorCmd, install: string): Row {
  const out = runVersion(cmd);
  return out
    ? { item: `${name}（${cmd}）`, status: 'ok', detail: out.split(/\r?\n/)[0] }
    : { item: `${name}（${cmd}）`, status: 'warn', detail: '不在 PATH 中', fix: install };
}

function checkDataDir(): Row {
  let dir = '';
  try {
    dir = resolveDataDir(process.env);
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.doctor-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.rmSync(probe);
    return { item: '数据目录可写', status: 'ok', detail: dir };
  } catch (e) {
    return { item: '数据目录可写', status: 'fail', detail: `${dir || '(未解析)'}：${(e as Error).message}`, fix: '检查目录权限，或用 NEXUS_DATA_DIR 指定其他目录' };
  }
}

function checkPort(): Promise<Row> {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.NEXUS_BIND_HOST || '127.0.0.1';
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', (e: NodeJS.ErrnoException) =>
      resolve({ item: '端口可用', status: 'fail', detail: `${host}:${port} ${e.code || e.message}`, fix: '关闭占用该端口的进程，或用 PORT 换一个端口' })
    );
    srv.listen(port, host, () => srv.close(() => resolve({ item: '端口可用', status: 'ok', detail: `${host}:${port}` })));
  });
}

async function main() {
  const rows: Row[] = [
    checkNode(),
    checkGit(),
    checkAgent('Codex', 'codex', '安装：npm i -g @openai/codex'),
    checkAgent('Claude Code', 'claude', '安装：npm i -g @anthropic-ai/claude-code'),
    checkDataDir(),
    await checkPort(),
  ];
  const mark: Record<Status, string> = { ok: '✅', warn: '⚠️', fail: '❌' };
  console.log('| 检查项 | 状态 | 详情 | 修复建议 |');
  console.log('|---|---|---|---|');
  for (const r of rows) console.log(`| ${r.item} | ${mark[r.status]} | ${r.detail} | ${r.fix ?? ''} |`);
  const failed = rows.filter((r) => r.status === 'fail').length;
  const warned = rows.filter((r) => r.status === 'warn').length;
  console.log(`\n${failed ? `❌ ${failed} 项必需检查未通过` : '✅ 必需检查全部通过'}${warned ? `；⚠️ ${warned} 项警告` : ''}`);
  process.exitCode = failed ? 1 : 0;
}

main();
