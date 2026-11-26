import path from 'node:path';

const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC';
const FIXED_PROBE_ARGS = new Set(['--version', '--help']);

/**
 * Parses `PATHEXT` into an ordered list of lowercase extensions starting with `.`.
 * @param {string | undefined} pathext
 * @returns {string[]}
 */
export function parsePathext(pathext) {
  const raw = (pathext && pathext.trim()) || DEFAULT_PATHEXT;
  const seen = new Set();
  const result = [];
  for (const part of raw.split(';')) {
    const ext = part.trim().toLowerCase();
    if (!ext) continue;
    const normalized = ext.startsWith('.') ? ext : `.${ext}`;
    if (!seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  }
  return result;
}

/**
 * Resolves the best Windows executable entry from `where` stdout lines.
 * Filters out extensionless files (such as npm sh shims) and entries not in `PATHEXT`,
 * preferring `.exe`, then `.cmd`/`.bat`, then remaining `PATHEXT` extensions in order.
 *
 * @param {string} whereOutput
 * @param {string} [pathext]
 * @returns {string | null}
 */
export function resolveWindowsCommand(whereOutput, pathext = process.env.PATHEXT) {
  if (!whereOutput || typeof whereOutput !== 'string') return null;

  const allowedExts = parsePathext(pathext);
  const allowedSet = new Set(allowedExts);
  const lines = whereOutput
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const candidates = [];
  for (let index = 0; index < lines.length; index++) {
    const filePath = lines[index];
    const ext = path.win32.extname(filePath).toLowerCase();
    if (!ext || !allowedSet.has(ext)) continue;
    candidates.push({ filePath, ext, index, rank: getExtensionRank(ext, allowedExts) });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.rank - b.rank || a.index - b.index);
  return candidates[0].filePath;
}

/**
 * Ranks allowed Windows extensions: `.exe` first, then `.cmd`/`.bat`, then other `PATHEXT` order.
 * @param {string} ext
 * @param {string[]} allowedExts
 * @returns {number}
 */
function getExtensionRank(ext, allowedExts) {
  if (ext === '.exe') return 0;
  if (ext === '.cmd') return 1;
  if (ext === '.bat') return 2;
  const idx = allowedExts.indexOf(ext);
  return 3 + (idx >= 0 ? idx : allowedExts.length);
}

/**
 * Returns true if the resolved Windows path requires `cmd.exe` shell execution.
 * @param {string} filePath
 * @returns {boolean}
 */
export function isWindowsBatchFile(filePath) {
  const ext = path.win32.extname(filePath).toLowerCase();
  return ext === '.cmd' || ext === '.bat';
}

/**
 * Builds a single shell command string for a fixed probe flag (`--version` / `--help`),
 * quoting the executable path when it contains spaces or shell metacharacters.
 *
 * @param {string} executablePath
 * @param {'--version' | '--help'} flag
 * @returns {string}
 */
export function buildWindowsShellCommand(executablePath, flag) {
  if (!FIXED_PROBE_ARGS.has(flag)) {
    throw new Error(`Unsupported probe flag: ${flag}`);
  }
  const safePath = /[\s()&^%!]/.test(executablePath)
    ? `"${executablePath}"`
    : executablePath;
  return `${safePath} ${flag}`;
}
