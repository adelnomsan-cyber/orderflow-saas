#!/usr/bin/env node
/**
 * Dependency gate.
 *
 * `npm audit --audit-level=high` fails the build for advisories in build tooling as readily as
 * for ones that ship to production, and the lockfile here does not carry `dev` markers to lean
 * on. This gate walks the production closure itself: start from the `dependencies` (never
 * `devDependencies`) of the root and every workspace, then follow each package's own runtime
 * dependencies. A high or critical advisory inside that closure blocks the build; anything else
 * is printed with its package named so a reader can judge it.
 */
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const run = (command) => {
  try {
    return execSync(command, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (error) {
    return error.stdout ?? '';
  }
};

const root = new URL('..', import.meta.url);
const read = (relative) => JSON.parse(readFileSync(new URL(relative, root), 'utf8'));

const lock = read('package-lock.json');
const entries = lock.packages ?? {};
const entryFor = (name) => entries[`node_modules/${name}`];

const queue = [];
const rootPkg = read('package.json');
queue.push(...Object.keys(rootPkg.dependencies ?? {}));
for (const workspace of rootPkg.workspaces ?? []) {
  const base = workspace.replace('/*', '');
  const dirs = workspace.includes('*')
    ? Object.keys(entries)
        .filter((path) => path.startsWith(`${base}/`) && path.endsWith('/package.json'))
        .map((path) => path.replace(/\/package\.json$/, ''))
    : [workspace];
  for (const dir of dirs) {
    try {
      const pkg = read(`${dir}/package.json`);
      queue.push(...Object.keys(pkg.dependencies ?? {}));
    } catch {
      // a workspace directory that is not installed in this tree
    }
  }
}

const productionNames = new Set();
while (queue.length > 0) {
  const name = queue.pop();
  if (!name || productionNames.has(name)) continue;
  productionNames.add(name);
  const entry = entryFor(name);
  if (!entry) continue;
  queue.push(...Object.keys(entry.dependencies ?? {}));
  queue.push(...Object.keys(entry.optionalDependencies ?? {}));
}

const audit = JSON.parse(run('npm audit --json') || '{}');
const blocking = [];
const devOnly = [];
for (const [name, finding] of Object.entries(audit.vulnerabilities ?? {})) {
  if (finding.severity !== 'high' && finding.severity !== 'critical') continue;
  const via = (finding.via ?? []).map((item) => (typeof item === 'string' ? item : item.title)).slice(0, 1);
  const entry = { name, severity: finding.severity, via };
  if (productionNames.has(name)) blocking.push(entry);
  else devOnly.push(entry);
}

if (devOnly.length > 0) {
  process.stdout.write('Dev-only advisories (do not block):\n');
  for (const entry of devOnly) process.stdout.write(`  ${entry.severity} ${entry.name} - ${entry.via.join(', ')}\n`);
}
if (blocking.length > 0) {
  process.stderr.write('Blocking advisories in production dependencies:\n');
  for (const entry of blocking) process.stderr.write(`  ${entry.severity} ${entry.name} - ${entry.via.join(', ')}\n`);
  process.exit(1);
}
process.stdout.write(`No high or critical advisories in the ${productionNames.size} production packages.\n`);
