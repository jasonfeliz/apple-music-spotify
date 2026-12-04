import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from './config.js';

export function dataPath(name) {
  const dir = loadConfig().dataDir;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return path.join(dir, name);
}

export function readJson(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(dataPath(name), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
}

export function writeJson(name, value, { mode = 0o600 } = {}) {
  const dest = dataPath(name);
  const tmp = `${dest}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode });
  fs.renameSync(tmp, dest);
  try {
    fs.chmodSync(dest, mode);
  } catch {
    // The file is already in place. A chmod failure should not lose the write.
  }
}

export function removeFile(name) {
  try {
    fs.unlinkSync(dataPath(name));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}
