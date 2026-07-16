const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function findEslintBin() {
  const npmBin = path.join(process.cwd(), 'node_modules', 'eslint', 'bin', 'eslint.js');
  if (fs.existsSync(npmBin)) {
    return npmBin;
  }

  const pnpmDir = path.join(process.cwd(), 'node_modules', '.pnpm');
  if (!fs.existsSync(pnpmDir)) {
    throw new Error('eslint package not found in node_modules');
  }

  const match = fs.readdirSync(pnpmDir)
    .find(entry => entry.startsWith('eslint@'));
  if (!match) {
    throw new Error('eslint package not found under node_modules/.pnpm');
  }

  const binPath = path.join(pnpmDir, match, 'node_modules', 'eslint', 'bin', 'eslint.js');
  if (!fs.existsSync(binPath)) {
    throw new Error(`eslint bin not found: ${binPath}`);
  }
  return binPath;
}

const binPath = findEslintBin();
const eslintArgs = [
  '--no-error-on-unmatched-pattern',
  '--max-warnings=0',
  ...process.argv.slice(2),
];

const result = spawnSync(process.execPath, [binPath, ...eslintArgs], {
  stdio: 'inherit',
  cwd: process.cwd(),
});

if (result.error) {
  throw result.error;
}

process.exit(result.status || 0);
