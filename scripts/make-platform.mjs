/**
 * Platform-aware build wrapper.
 *
 * Usage:
 *   node scripts/make-platform.mjs mac   → sets version from versions.json["mac"], runs forge for darwin
 *   node scripts/make-platform.mjs win   → sets version from versions.json["win"], runs forge for win32
 *
 * The script temporarily patches package.json's "version" field, runs
 * electron-forge make, then restores the original value — even on failure.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

const platform = process.argv[2];
if (!platform || !['mac', 'win', 'linux'].includes(platform)) {
  console.error('Usage: node scripts/make-platform.mjs <mac|win|linux> [extra forge args...]');
  process.exit(1);
}

// Any args after the platform are forwarded to electron-forge make
const extraArgs = process.argv.slice(3);
const versionsPath = path.join(root, 'versions.json');
const packagePath = path.join(root, 'package.json');
const forgeEntry = require.resolve('@electron-forge/cli/dist/electron-forge.js');
const forgePlatform = platform === 'mac' ? 'darwin' : platform === 'win' ? 'win32' : 'linux';

const versions = JSON.parse(fs.readFileSync(versionsPath, 'utf8'));
const targetVersion = versions[platform];

if (!targetVersion) {
  console.error(`No version entry for "${platform}" in versions.json`);
  process.exit(1);
}

const pkg = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
const originalVersion = pkg.version;

// Patch
pkg.version = targetVersion;
fs.writeFileSync(packagePath, JSON.stringify(pkg, null, 2) + '\n');
console.log(`[make-platform] version → ${targetVersion} (${platform})`);

let exitCode = 0;
try {
  // Invoke Forge's Node entry directly. Spawning the Windows .cmd shim through
  // shell:true breaks when the repository path contains spaces.
  const spawnEnv = { ...process.env };
  // Windows names it `Path`; a second `PATH` key would replace the real search path.
  for (const key of Object.keys(spawnEnv)) {
    if (key !== 'PATH' && key.toUpperCase() === 'PATH') {
      spawnEnv.PATH = spawnEnv[key];
      delete spawnEnv[key];
    }
  }
  const windowsRoot = spawnEnv.SystemRoot ?? spawnEnv.WINDIR;
  if (process.platform === 'win32' && windowsRoot) {
    const system32 = path.join(windowsRoot, 'System32');
    spawnEnv.PATH = [
      system32,
      path.join(system32, 'WindowsPowerShell', 'v1.0'),
      spawnEnv.PATH ?? '',
    ].join(path.delimiter);
  }
  let pnpmShimDir;
  const temporaryVendorAliases = [];
  if (process.platform === 'win32') {
    pnpmShimDir = path.join(os.tmpdir(), `framewright-build-tools-${process.pid}`);
    fs.mkdirSync(pnpmShimDir, { recursive: true });
    const pathEntries = (spawnEnv.PATH ?? '').split(path.delimiter);
    const pnpmAvailable = pathEntries.some((entry) =>
      ['pnpm.cmd', 'pnpm.exe'].some((name) => fs.existsSync(path.join(entry, name))),
    );
    const corepackCmd = path.join(path.dirname(process.execPath), 'corepack.cmd');
    if (!pnpmAvailable && fs.existsSync(corepackCmd)) {
      fs.writeFileSync(path.join(pnpmShimDir, 'pnpm.cmd'), `@"${corepackCmd}" pnpm %*\r\n`);
    }
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
    const vendor = path.join(root, 'node_modules', 'electron-winstaller', 'vendor');
    const sevenZipExe = path.join(vendor, `7z-${arch}.exe`);
    const sevenZipDll = path.join(vendor, `7z-${arch}.dll`);
    if (fs.existsSync(sevenZipExe) && fs.existsSync(sevenZipDll)) {
      fs.copyFileSync(sevenZipExe, path.join(pnpmShimDir, '7z.exe'));
      fs.copyFileSync(sevenZipDll, path.join(pnpmShimDir, `7z-${arch}.dll`));
      fs.copyFileSync(sevenZipDll, path.join(pnpmShimDir, '7z.dll'));
      // Squirrel resolves 7z.exe relative to its vendor directory on some
      // Windows hosts, not from PATH. Add temporary adjacent aliases too.
      for (const [source, alias] of [
        [sevenZipExe, path.join(vendor, '7z.exe')],
        [sevenZipDll, path.join(vendor, '7z.dll')],
      ]) {
        if (!fs.existsSync(alias)) {
          fs.copyFileSync(source, alias);
          temporaryVendorAliases.push(alias);
        }
      }
      spawnEnv.PATH = `${vendor}${path.delimiter}${pnpmShimDir}${path.delimiter}${spawnEnv.PATH ?? ''}`;
    } else {
      spawnEnv.PATH = `${pnpmShimDir}${path.delimiter}${spawnEnv.PATH ?? ''}`;
    }
  }
  const result = spawnSync(
    process.execPath,
    [forgeEntry, 'make', '--platform', forgePlatform, ...extraArgs],
    {
      stdio: 'inherit',
      cwd: root,
      env: spawnEnv,
      shell: false,
    },
  );
  for (const alias of temporaryVendorAliases) {
    fs.rmSync(alias, { force: true });
  }
  if (pnpmShimDir) {
    fs.rmSync(pnpmShimDir, { recursive: true, force: true });
  }
  if (result.error) {
    console.error(`[make-platform] Failed to spawn electron-forge: ${result.error.message}`);
  }
  exitCode = result.status ?? 1;
} finally {
  // Restore
  pkg.version = originalVersion;
  fs.writeFileSync(packagePath, JSON.stringify(pkg, null, 2) + '\n');
  console.log(`[make-platform] version restored → ${originalVersion}`);
}

process.exit(exitCode);
