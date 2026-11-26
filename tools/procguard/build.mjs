import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const manifestPath = path.join(__dirname, 'Cargo.toml');
const targetExe = path.join(__dirname, 'target', 'release', 'nexus-procguard.exe');
const binDir = path.join(__dirname, 'bin');
const fixedExe = path.join(binDir, 'nexus-procguard.exe');

const env = { ...process.env };
const cargoBin = path.join(process.env.USERPROFILE || '', '.cargo', 'bin');
if (cargoBin && fs.existsSync(path.join(cargoBin, 'cargo.exe'))) {
  env.PATH = `${cargoBin};${env.PATH || ''}`;
}

execFileSync('cargo', ['build', '--release', '--manifest-path', manifestPath], {
  stdio: 'inherit',
  env,
  shell: false,
});

if (!fs.existsSync(targetExe)) {
  throw new Error(`Expected release binary not found at ${targetExe}`);
}

fs.mkdirSync(binDir, { recursive: true });
fs.copyFileSync(targetExe, fixedExe);

const stat = fs.statSync(fixedExe);
console.log(`[procguard-build] Built: ${fixedExe} (${stat.size} bytes)`);
