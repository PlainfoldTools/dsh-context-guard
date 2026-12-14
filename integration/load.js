/**
 * Resolve a DSH checkout's workspace packages by manifest.
 * Package-name resolution is not enough here: no single installed package depends on
 * every module these integration checks mount, and hoisted `node_modules` only holds
 * the packages some workspace package already declares.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Index every package under `<root>/packages/*|*` and `<root>/vendor/*` by its manifest name.
 * @param {string} [root] - DSH checkout root; defaults to the sibling `../dsh`.
 * @returns {{ root: string, load: (name: string) => Promise<any> }} the resolved root and an importer for `@deepseek-ai/<name>`.
 */
export function workspace(root = '../dsh') {
  const base = resolve(root);
  const entries = new Map();
  const collect = directory => {
    let manifest;
    try { manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')); } catch { return; }
    if (typeof manifest.name === 'string' && !entries.has(manifest.name)) {
      entries.set(manifest.name, join(directory, manifest.main ?? './lib/index.js'));
    }
  };
  for (const group of readdirSync(join(base, 'packages'), { withFileTypes: true })) {
    if (!group.isDirectory()) continue;
    const groupDir = join(base, 'packages', group.name);
    for (const entry of readdirSync(groupDir, { withFileTypes: true })) {
      if (entry.isDirectory()) collect(join(groupDir, entry.name));
    }
  }
  for (const entry of readdirSync(join(base, 'vendor'), { withFileTypes: true })) {
    if (entry.isDirectory()) collect(join(base, 'vendor', entry.name));
  }
  return {
    root: base,
    load: async name => {
      const entry = entries.get(name.includes('/') ? name : `@deepseek-ai/${name}`);
      if (entry === undefined) throw new Error(`workspace package ${name} is not in the checkout at ${base}`);
      return import(pathToFileURL(entry).href);
    },
  };
}
