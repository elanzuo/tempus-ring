import {
  copyFileSync,
  readFileSync,
  writeFileSync,
  statSync,
  renameSync,
  readdirSync,
} from 'node:fs';
import { join, basename } from 'node:path';

function packages(version) {
  const name = `Tempus Ring_${version}`;
  return [
    [
      'aarch64-apple-darwin',
      'darwin-aarch64',
      'macos/Tempus Ring.app.tar.gz',
      name + '_aarch64.app.tar.gz',
    ],
    [
      'x86_64-apple-darwin',
      'darwin-x86_64',
      'macos/Tempus Ring.app.tar.gz',
      name + '_x64.app.tar.gz',
    ],
    ['x86_64-pc-windows-msvc', 'windows-x86_64-msi', `msi/${name}_x64_en-US.msi`],
    ['x86_64-pc-windows-msvc', 'windows-x86_64-nsis', `nsis/${name}_x64-setup.exe`],
    ['x86_64-unknown-linux-gnu', 'linux-x86_64', `appimage/${name}_amd64.AppImage`],
  ];
}

/** Stage signatures beside existing installers and disambiguate identically named Mac archives. */
export function stageUpdates(target, bundle, output, version) {
  for (const [platform, , path, file = basename(path)] of packages(version)) {
    if (platform !== target) continue;
    if (!statSync(join(bundle, path + '.sig')).size) throw new Error('Empty signature for ' + file);
    if (platform.endsWith('darwin')) copyFileSync(join(bundle, path), join(output, file));
    copyFileSync(join(bundle, path + '.sig'), join(output, file + '.sig'));
  }
}

/** Match GitHub's asset names exactly and embed each signature, never its URL. */
export function manifest(version, repo, signatureFor) {
  const platforms = {};
  for (const [, key, path, file = basename(path)] of packages(version)) {
    const name = file.replaceAll(' ', '.');
    const signature = signatureFor(name).trim();
    if (!signature) throw new Error('Missing signature for ' + name);
    platforms[key] = {
      signature,
      url: `https://github.com/${repo}/releases/download/v${version}/${name}`,
    };
  }
  return { version, platforms };
}

if (import.meta.main) {
  const { version } = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'));
  if ('v' + version !== process.env.GITHUB_REF_NAME) throw new Error('Version and tag differ');
  const dir = 'installers/';
  for (const file of readdirSync(dir))
    if (file.includes(' ')) renameSync(dir + file, dir + file.replaceAll(' ', '.'));
  const data = manifest(version, process.env.GITHUB_REPOSITORY, (name) => {
    if (!statSync(dir + name).size) throw new Error('Empty package: ' + name);
    return readFileSync(dir + name + '.sig', 'utf8');
  });
  writeFileSync(dir + 'latest.json', JSON.stringify(data, null, 2));
}
