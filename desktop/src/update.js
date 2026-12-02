'use strict';
// `fetch-desktop update`: installs the newest release over this copy, the
// same way it was installed (pacman, apt, AppImage, the Windows installer or
// the Mac app), after checking the download against the release's
// SHA256SUMS. `fetch-desktop update -check` only says whether there is one.
//
// The helpers at the top don't need Electron, so they can be unit tested.

const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isNewer, cleanEnv } = require('./version');

// The repository whose releases this copy updates from. CI sets it to the
// repository that built the app, so a fork updates from itself.
function updateRepo() {
  try {
    const pkg = require('../package.json');
    if (typeof pkg.updateRepo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(pkg.updateRepo)) return pkg.updateRepo;
  } catch { /* fall through */ }
  return 'horsehound/fetch';
}

// The release file for this kind of install, or '' if there is none.
function assetName(platform, arch, kind) {
  if (platform === 'win32') return arch === 'x64' ? 'Fetch-desktop-win-x64.exe' : '';
  if (platform === 'darwin') return arch === 'arm64' || arch === 'x64' ? `Fetch-desktop-mac-${arch}.dmg` : '';
  if (platform !== 'linux' || arch !== 'x64') return '';
  return {
    appimage: 'Fetch-desktop-linux-x86_64.AppImage',
    pacman: 'Fetch-desktop-linux-x64.pacman',
    deb: 'Fetch-desktop-linux-amd64.deb',
  }[kind] || '';
}

// The checksum for one file in a SHA256SUMS file, or ''.
function checksumFor(sums, name) {
  for (const line of String(sums).split('\n')) {
    const m = line.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
    if (m && m[2].trim() === name) return m[1].toLowerCase();
  }
  return '';
}

// The .app bundle an executable lives in on a Mac, or ''.
function macBundle(execPath) {
  const i = execPath.indexOf('.app/');
  return i < 0 ? '' : execPath.slice(0, i + 4);
}

// How this copy was installed: appimage, pacman, deb, windows, mac or ''.
function detectKind({ platform = process.platform, env = process.env, execPath = process.execPath, owns = ownedBy } = {}) {
  if (platform === 'win32') return 'windows';
  if (platform === 'darwin') return macBundle(execPath) ? 'mac' : '';
  if (platform !== 'linux') return '';
  if (env.APPIMAGE) return 'appimage';
  if (owns('pacman', ['-Qqo', execPath])) return 'pacman';
  if (owns('dpkg', ['-S', execPath])) return 'deb';
  return '';
}

function ownedBy(cmd, args) {
  try {
    return spawnSync(cmd, args, { stdio: 'ignore' }).status === 0;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- network

const HEADERS = { 'User-Agent': 'fetch-desktop', Accept: 'application/vnd.github+json' };

async function latestRelease(repo) {
  const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers: HEADERS });
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${repo}'s latest release`);
  const rel = await res.json();
  const assets = {};
  for (const a of rel.assets || []) assets[a.name] = a.browser_download_url;
  return { version: String(rel.tag_name || '').replace(/^v/, ''), assets, page: rel.html_url };
}

async function getText(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'fetch-desktop' } });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.text();
}

// Downloads to a file in dir, checking its SHA-256 as it arrives.
async function download(url, dir, name, want) {
  const res = await fetch(url, { headers: { 'User-Agent': 'fetch-desktop' } });
  if (!res.ok || !res.body) throw new Error(`downloading ${name}: ${res.status}`);
  const file = path.join(dir, name);
  const out = fs.createWriteStream(file, { mode: 0o644 });
  const hash = crypto.createHash('sha256');
  for await (const chunk of res.body) {
    hash.update(chunk);
    if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
  }
  await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
  const got = hash.digest('hex');
  if (got !== want) {
    fs.rmSync(file, { force: true });
    throw new Error(`checksum mismatch for ${name}: got ${got}, the release says ${want}`);
  }
  return file;
}

// ---------------------------------------------------------------- installing

function run(cmd, args) {
  const r = spawnSync(cmd, args, { stdio: 'inherit' });
  if (r.error) throw new Error(`couldn't run ${cmd}: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (exit ${r.status})`);
}

const has = (cmd) => spawnSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' }).status === 0;

// Runs a package manager as root: directly, with sudo in a terminal, or with
// pkexec (a password dialog) when there is no terminal.
function runAsRoot(cmd, args) {
  if (process.getuid && process.getuid() === 0) return run(cmd, args);
  if (process.stdin.isTTY && has('sudo')) return run('sudo', [cmd, ...args]);
  if (has('pkexec')) return run('pkexec', [cmd, ...args]);
  throw new Error(`installing needs root: run  sudo ${cmd} ${args.join(' ')}`);
}

function installAppImage(file, target) {
  // Next to the old one first, so the final rename can't cross file systems.
  const next = `${target}.new`;
  try {
    fs.copyFileSync(file, next);
    fs.chmodSync(next, 0o755);
    fs.renameSync(next, target);
  } catch (err) {
    fs.rmSync(next, { force: true });
    throw new Error(`couldn't replace ${target}: ${err.message}`);
  }
  return target;
}

function installMac(file, bundle, dir) {
  const mount = path.join(dir, 'mnt');
  fs.mkdirSync(mount);
  run('hdiutil', ['attach', '-nobrowse', '-readonly', '-quiet', '-mountpoint', mount, file]);
  try {
    const app = fs.readdirSync(mount).find((n) => n.endsWith('.app'));
    if (!app) throw new Error('the disk image has no app in it');
    const next = `${bundle}.new`, old = `${bundle}.old`;
    fs.rmSync(next, { recursive: true, force: true });
    fs.rmSync(old, { recursive: true, force: true });
    run('ditto', [path.join(mount, app), next]);
    fs.renameSync(bundle, old);
    fs.renameSync(next, bundle);
    fs.rmSync(old, { recursive: true, force: true });
  } finally {
    spawnSync('hdiutil', ['detach', '-quiet', mount], { stdio: 'ignore' });
  }
  return path.join(bundle, 'Contents', 'MacOS', path.basename(process.execPath));
}

// Starts the new version quietly. If the old one is still in the tray, it
// sees a newer copy start and hands over to it (see handOver in main.js).
function relaunch(exe) {
  if (process.getuid && process.getuid() === 0) return false; // not as root
  try {
    spawn(exe, ['--hidden'], { detached: true, stdio: 'ignore', env: cleanEnv(process.env) }).unref();
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- the command

async function update({ current, packaged, check = false, force = false, log = console.log }) {
  if (!packaged) return { code: 1, message: 'This is Fetch running from source: update it with git pull.' };
  const repo = updateRepo();
  const rel = await latestRelease(repo);
  if (!rel.version) throw new Error(`${repo} has no release yet`);
  const newer = isNewer(rel.version, current);
  if (!newer && !force) return { code: 0, message: `Fetch ${current} is up to date.` };
  if (check) return { code: 0, message: `Fetch ${rel.version} is available (this is ${current}). Run: fetch-desktop update` };

  const kind = detectKind();
  const name = assetName(process.platform, process.arch, kind);
  if (!name || !rel.assets[name]) {
    return { code: 1, message: `Can't tell how this copy was installed, so it can't update itself. Download Fetch ${rel.version} from ${rel.page}` };
  }
  const sums = rel.assets.SHA256SUMS ? await getText(rel.assets.SHA256SUMS) : '';
  const want = checksumFor(sums, name);
  if (!want) throw new Error(`the release doesn't list a checksum for ${name}, so it won't be installed`);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-update-'));
  try {
    log(`Downloading Fetch ${rel.version} (this is ${current})…`);
    const file = await download(rel.assets[name], dir, name, want);
    log('Installing…');
    let exe = process.execPath;
    switch (kind) {
      case 'windows':
        // The installer closes the running copy, installs quietly and starts
        // the new one; it has to outlive this process, so it keeps its file.
        spawn(file, ['/S', '--force-run'], { detached: true, stdio: 'ignore' }).unref();
        return { code: 0, message: `Installing Fetch ${rel.version}. It starts again by itself in a moment.`, keep: true };
      case 'appimage': exe = installAppImage(file, process.env.APPIMAGE); break;
      case 'pacman': runAsRoot('pacman', ['-U', '--noconfirm', file]); break;
      case 'deb': runAsRoot('apt-get', ['install', '-y', file]); break;
      case 'mac': exe = installMac(file, macBundle(process.execPath), dir); break;
      default: throw new Error(`don't know how to install ${kind}`);
    }
    const restarted = relaunch(exe);
    return {
      code: 0,
      message: `Fetch ${rel.version} is installed.` + (restarted ? ' It is running in the tray (and replaced the old copy if one was running).' : ' Quit Fetch from the tray and start it again.'),
    };
  } finally {
    // The Windows installer still needs its file; everything else is done.
    if (kind !== 'windows') fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Runs the command and exits. Windows shows no console for an app like this,
// so the result also comes as a message box there.
async function cli(app, args) {
  const opts = { current: app.getVersion(), packaged: app.isPackaged, check: args.includes('-check') || args.includes('--check'), force: args.includes('-force') || args.includes('--force') };
  let result;
  try {
    result = await update(opts);
  } catch (err) {
    result = { code: 1, message: `Update failed: ${err.message}` };
  }
  (result.code ? console.error : console.log)(result.message);
  if (process.platform === 'win32') {
    await app.whenReady();
    const { dialog } = require('electron');
    await dialog.showMessageBox({ type: result.code ? 'error' : 'info', title: 'Fetch', message: result.message });
  }
  app.exit(result.code);
}

module.exports = { cli, update, assetName, checksumFor, detectKind, macBundle, updateRepo };
