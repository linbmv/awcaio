import fs from 'node:fs/promises';
import path from 'node:path';
import { builtinModules } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCAN_TARGETS = ['api', 'backend', 'server.js'];
const SKIPPED_DIRS = new Set(['node_modules', '.git', '.claude', 'data', 'backup', 'coverage']);
const DYNAMIC_IMPORT_RE = /import\s*\(\s*(['"])([^'"]+)\1\s*\)/g;
const BUILTINS = new Set([...builtinModules, ...builtinModules.map(name => `node:${name}`)]);

async function pathExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function collectFiles(targetPath, files = []) {
  const stat = await fs.stat(targetPath);
  if (stat.isFile()) {
    if (/\.(mjs|cjs|js)$/.test(targetPath)) files.push(targetPath);
    return files;
  }

  for (const entry of await fs.readdir(targetPath, { withFileTypes: true })) {
    if (entry.isDirectory() && SKIPPED_DIRS.has(entry.name)) continue;
    await collectFiles(path.join(targetPath, entry.name), files);
  }
  return files;
}

async function resolveRelativeImport(fromFile, specifier) {
  const resolved = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [resolved, `${resolved}.js`, `${resolved}.mjs`, path.join(resolved, 'index.js')];
  for (const candidate of candidates) {
    if (await pathExists(candidate)) return null;
  }
  return { file: path.relative(ROOT, fromFile), specifier };
}

async function findMissingDynamicImports() {
  const files = [];
  for (const target of SCAN_TARGETS) {
    await collectFiles(path.join(ROOT, target), files);
  }

  const missing = [];
  for (const file of files) {
    const content = await fs.readFile(file, 'utf8');
    for (const match of content.matchAll(DYNAMIC_IMPORT_RE)) {
      const specifier = match[2];
      if (BUILTINS.has(specifier) || !specifier.startsWith('.')) continue;
      const miss = await resolveRelativeImport(file, specifier);
      if (miss) missing.push(miss);
    }
  }
  return missing;
}

const missing = await findMissingDynamicImports();
if (missing.length > 0) {
  console.error('Missing dynamic import targets:');
  for (const item of missing) {
    console.error(`- ${item.file}: ${item.specifier}`);
  }
  process.exit(1);
}

console.log(`✅ dynamic import smoke passed (${SCAN_TARGETS.join(', ')})`);
