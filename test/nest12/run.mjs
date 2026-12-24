import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.DATABASE_URL) {
  throw new Error('Set DATABASE_URL to a disposable PostgreSQL test database.');
}

// Install outside the checkout so unresolved imports cannot fall back to Nest 11.
const temp = mkdtempSync(join(tmpdir(), 'pagination-nest12-'));
function npm(cwd, ...args) {
  execFileSync(process.execPath, [process.env.npm_execpath, ...args], { cwd, stdio: 'inherit' });
}

try {
  npm(process.cwd(), 'pack', '--silent', '--pack-destination', temp);
  const tarball = join(temp, readdirSync(temp).find(file => file.endsWith('.tgz')));
  for (const version of ['12.0.1', '12.7.6']) {
    const dir = join(temp, version);
    cpSync('test/nest12/app', dir, { recursive: true });
    console.log(`Checking the packed package with Nest ${version}`);
    npm(
      dir, 'install', '--strict-peer-deps', '--no-legacy-peer-deps',
      '--no-save', '--no-fund', '--no-audit', tarball,
      ...['common', 'core', 'platform-express'].map(name => `@nestjs/${name}@${version}`),
    );
    npm(dir, 'test');
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
