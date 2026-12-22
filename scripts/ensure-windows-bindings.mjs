import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const cwd = process.cwd();
const isWinX64 = process.platform === 'win32' && process.arch === 'x64';
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function readInstalledVersion(pkgName) {
  const pkgPath = path.join(cwd, 'node_modules', ...pkgName.split('/'), 'package.json');
  if (!fs.existsSync(pkgPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version || null;
  } catch {
    return null;
  }
}

function getNpmConfig(key) {
  try {
    return execFileSync(npmCmd, ['config', 'get', key], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: process.platform === 'win32',
    }).trim();
  } catch {
    return '<unknown>';
  }
}

function checkFile(relPath) {
  const full = path.join(cwd, relPath);
  if (!fs.existsSync(full)) return { exists: false, size: 0, full };
  try {
    const stat = fs.statSync(full);
    return { exists: true, size: stat.size, full };
  } catch {
    return { exists: false, size: 0, full };
  }
}

function tryRequire(pkgName) {
  try {
    require(pkgName);
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
}

function installExact(pkgSpec, extraArgs = []) {
  console.log(`[repair] Running: npm install --no-save --include=optional --no-audit --no-fund ${extraArgs.join(' ')} ${pkgSpec}`);
  execFileSync(
    npmCmd,
    ['install', '--no-save', '--include=optional', '--no-audit', '--no-fund', ...extraArgs, pkgSpec],
    {
      cwd,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    }
  );
}

console.log('=== FoodSystem POS Build Diagnostics ===');
console.log(`Platform: ${process.platform}-${process.arch}`);
console.log(`Node: ${process.version}`);
console.log(`npm config optional: ${getNpmConfig('optional')}`);
console.log(`npm config omit: ${getNpmConfig('omit')}`);
console.log(`vite version: ${readInstalledVersion('vite') || 'NOT INSTALLED'}`);
console.log(`rolldown version: ${readInstalledVersion('rolldown') || 'NOT INSTALLED'}`);
console.log(`esbuild version: ${readInstalledVersion('esbuild') || 'NOT INSTALLED'}`);
console.log(`@tailwindcss/oxide version: ${readInstalledVersion('@tailwindcss/oxide') || 'NOT INSTALLED'}`);
console.log(`lightningcss version: ${readInstalledVersion('lightningcss') || 'NOT INSTALLED'}`);

const rolldownDir = path.join(cwd, 'node_modules', '@rolldown');
if (fs.existsSync(rolldownDir)) {
  console.log(`node_modules/@rolldown contents: ${fs.readdirSync(rolldownDir).join(', ')}`);
} else {
  console.log('node_modules/@rolldown contents: <directory missing>');
}

if (!isWinX64) {
  console.log('[info] Current runner is not win32-x64; skipping Windows native binding enforcement.');
  process.exit(0);
}

const winTargets = [
  {
    parent: 'rolldown',
    pkg: '@rolldown/binding-win32-x64-msvc',
    binary: 'node_modules/@rolldown/binding-win32-x64-msvc/rolldown-binding.win32-x64-msvc.node',
    testRequire: true,
    wasiFallback: '@rolldown/binding-wasm32-wasi',
  },
  {
    parent: 'esbuild',
    pkg: '@esbuild/win32-x64',
    binary: 'node_modules/@esbuild/win32-x64/esbuild.exe',
    testRequire: false,
  },
  {
    parent: '@tailwindcss/oxide',
    pkg: '@tailwindcss/oxide-win32-x64-msvc',
    binary: 'node_modules/@tailwindcss/oxide-win32-x64-msvc/tailwindcss-oxide.win32-x64-msvc.node',
    testRequire: true,
  },
  {
    parent: 'lightningcss',
    pkg: 'lightningcss-win32-x64-msvc',
    binary: 'node_modules/lightningcss-win32-x64-msvc/lightningcss.win32-x64-msvc.node',
    testRequire: true,
  },
];

for (const target of winTargets) {
  const expectedVer = readInstalledVersion(target.parent);
  if (!expectedVer) {
    console.error(`[error] Parent package not installed: ${target.parent}`);
    process.exit(1);
  }

  let fileCheck = checkFile(target.binary);
  let installedVer = readInstalledVersion(target.pkg);
  let reqCheck = target.testRequire ? tryRequire(target.pkg) : { ok: true, error: null };

  console.log(
    `[check] ${target.pkg}: expected=${expectedVer} installed=${installedVer || 'MISSING'} file=${fileCheck.exists ? `${fileCheck.size}B` : 'MISSING'} require=${reqCheck.ok ? 'OK' : `FAIL (${reqCheck.error})`}`
  );

  if (fileCheck.exists && installedVer === expectedVer && reqCheck.ok) {
    continue;
  }

  // Attempt exact-version install matching parent package version
  console.log(`[repair] Installing exact matching Windows binding: ${target.pkg}@${expectedVer}`);
  try {
    installExact(`${target.pkg}@${expectedVer}`);
  } catch (err) {
    console.warn(`[warn] Standard install failed for ${target.pkg}@${expectedVer}, retrying with --force...`, err?.message || err);
    installExact(`${target.pkg}@${expectedVer}`, ['--force']);
  }

  fileCheck = checkFile(target.binary);
  installedVer = readInstalledVersion(target.pkg);
  reqCheck = target.testRequire ? tryRequire(target.pkg) : { ok: true, error: null };

  console.log(
    `[recheck] ${target.pkg}: expected=${expectedVer} installed=${installedVer || 'MISSING'} file=${fileCheck.exists ? `${fileCheck.size}B` : 'MISSING'} require=${reqCheck.ok ? 'OK' : `FAIL (${reqCheck.error})`}`
  );

  if (fileCheck.exists && installedVer === expectedVer && reqCheck.ok) {
    continue;
  }

  // If native rolldown binding still cannot load (e.g. missing VC++ runtime DLL), switch automatically to official WASI binding
  if (target.wasiFallback) {
    console.warn(`[fallback] Native ${target.pkg} unavailable; installing official WASI binding ${target.wasiFallback}@${expectedVer}...`);
    installExact(`${target.wasiFallback}@${expectedVer}`);
    const wasiCheck = tryRequire(target.wasiFallback);
    if (!wasiCheck.ok) {
      console.error(`[error] WASI fallback ${target.wasiFallback} also failed to load: ${wasiCheck.error}`);
      process.exit(1);
    }
    if (process.env.GITHUB_ENV) {
      fs.appendFileSync(process.env.GITHUB_ENV, 'NAPI_RS_FORCE_WASI=true\n', 'utf8');
    }
    console.log(`[fallback-ok] Enabled NAPI_RS_FORCE_WASI=true using ${target.wasiFallback}@${expectedVer}`);
    continue;
  }

  console.error(`[error] Failed to verify required Windows binding ${target.pkg}@${expectedVer}`);
  process.exit(1);
}

console.log('=== All Windows x64 bindings verified and ready for Vite Build ===');
