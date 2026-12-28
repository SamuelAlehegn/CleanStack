import { readFile, writeFile } from 'node:fs/promises';

const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const lockPath = new URL('../package-lock.json', import.meta.url);
const lock = JSON.parse(await readFile(lockPath, 'utf8'));

let changed = false;

if (lock.version !== packageJson.version) {
  lock.version = packageJson.version;
  changed = true;
}

if (lock.packages?.[''] && lock.packages[''].version !== packageJson.version) {
  lock.packages[''].version = packageJson.version;
  changed = true;
}

if (changed) {
  await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
}
