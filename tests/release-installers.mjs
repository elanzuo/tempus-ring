import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { stageInstallers } from '../.github/scripts/stage-installers.mjs';

const linux = 'x86_64-unknown-linux-gnu';
const appImage = 'appimage/Tempus Ring_1.2.3_amd64.AppImage';
const deb = 'deb/Tempus Ring_1.2.3_amd64.deb';
const rpm = 'rpm/Tempus Ring-1.2.3-1.x86_64.rpm';

function fixture(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'installers-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const name of files) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, 'installer');
  }
  const output = join(root, 'out');
  return () => {
    stageInstallers(linux, root, output, { productName: 'Tempus Ring', version: '1.2.3' });
    return readdirSync(output).sort();
  };
}

test('stage only current installers, including RPM, without bundler tools', (t) => {
  const stage = fixture(t, [
    appImage,
    deb,
    rpm,
    'appimage/tools/linuxdeploy.AppImage',
    'appimage/other.AppImage',
    'deb/Tempus Ring_1.2.2_amd64.deb',
  ]);
  assert.deepEqual(stage(), [
    'Tempus Ring-1.2.3-1.x86_64.rpm',
    'Tempus Ring_1.2.3_amd64.AppImage',
    'Tempus Ring_1.2.3_amd64.deb',
  ]);
});

test('a missing RPM fails the build', (t) => {
  assert.throws(fixture(t, [appImage, deb]), /\.rpm/);
});

test('an empty installer fails the build', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'empty-dmg-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'dmg'));
  writeFileSync(join(root, 'dmg/Tempus Ring_1.2.3_x64.dmg'), '');
  assert.throws(
    () =>
      stageInstallers('x86_64-apple-darwin', root, join(root, 'out'), {
        productName: 'Tempus Ring',
        version: '1.2.3',
      }),
    /\.dmg/
  );
});
