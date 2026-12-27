import { stageUpdates } from './update-manifest.mjs';
import { copyFileSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

/** Copy only the expected final bundles. Tauri also stores packaging tools under bundle/. */
export function stageInstallers(target, bundle, output, { productName, version }) {
  const name = `${productName}_${version}`;
  const installers = {
    'aarch64-apple-darwin': [`dmg/${name}_aarch64.dmg`],
    'x86_64-apple-darwin': [`dmg/${name}_x64.dmg`],
    'x86_64-pc-windows-msvc': [`msi/${name}_x64_en-US.msi`, `nsis/${name}_x64-setup.exe`],
    'x86_64-unknown-linux-gnu': [
      `appimage/${name}_amd64.AppImage`,
      `deb/${name}_amd64.deb`,
      `rpm/${productName}-${version}-1.x86_64.rpm`,
    ],
  };
  if (!Object.hasOwn(installers, target)) throw new Error(`Unsupported target: ${target}`);

  mkdirSync(output);
  for (const file of installers[target]) {
    const source = join(bundle, file);
    const stat = lstatSync(source);
    if (!stat.isFile() || stat.size === 0) throw new Error(`Invalid installer: ${source}`);
    copyFileSync(source, join(output, basename(file)));
  }
}

if (import.meta.main) {
  const target = process.argv[2];
  const config = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'));
  stageInstallers(target, join('src-tauri/target', target, 'release/bundle'), 'installers', config);
  if (process.env.GITHUB_REF_TYPE === 'tag')
    stageUpdates(
      target,
      join('src-tauri/target', target, 'release/bundle'),
      'installers',
      config.version
    );
}
