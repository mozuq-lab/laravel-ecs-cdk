import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const script = resolve(__dirname, '../../scripts/create-source-zip.sh');

describe('create-source-zip', () => {
  let fixture: string;

  function file(path: string, contents = path): void {
    const destination = join(fixture, path);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, contents);
  }

  function run(environment: NodeJS.ProcessEnv = {}) {
    return spawnSync('bash', [join(fixture, 'scripts/create-source-zip.sh')], {
      cwd: fixture,
      env: { ...process.env, ...environment },
      encoding: 'utf8',
    });
  }

  function entries(): string[] {
    return execFileSync('unzip', ['-Z1', join(fixture, 'source.zip')], { encoding: 'utf8' })
      .trim().split('\n').map((entry) => entry.replace(/^\.\//, ''));
  }

  beforeEach(() => {
    fixture = mkdtempSync(join(tmpdir(), 'source zip $literal-'));
    mkdirSync(join(fixture, 'scripts'));
    mkdirSync(join(fixture, 'laravel'));
    copyFileSync(script, join(fixture, 'scripts/create-source-zip.sh'));
  });

  afterEach(() => rmSync(fixture, { recursive: true, force: true }));

  test('archives deployable Laravel source, frontend inputs, and empty runtime directories at the root', () => {
    const source = [
      'buildspec.yml', 'Dockerfile', '.env.example', 'artisan',
      'composer.json', 'composer.lock', 'package.json', 'package-lock.json',
      'vite.config.ts', 'app/Http/Controllers/Example.php',
      'resources/js/app.js', 'resources/css/app.css', 'resources/views/welcome.blade.php',
      'config/database.php', 'database/migrations/create_todos.php', 'public/index.php',
      'nginx/conf.d/app.conf', 'docker/entrypoint.sh', 'docker/php-fpm.conf', 'docker/supervisord.conf',
      'bootstrap/cache/.gitignore', 'storage/logs/.gitignore', 'storage/framework/.gitignore',
      'storage/framework/cache/.gitignore', 'storage/framework/cache/data/.gitignore',
      'storage/framework/sessions/.gitignore', 'storage/framework/views/.gitignore',
      'storage/framework/testing/.gitignore',
      'storage/app/.gitignore', 'storage/app/private/.gitignore', 'storage/app/public/.gitignore',
      'resources/js/file with spaces.js', 'resources/js/$literal [name].js',
    ];
    for (const path of source) file(`laravel/${path}`, `source:${path}`);
    chmodSync(join(fixture, 'laravel/artisan'), 0o755);
    chmodSync(join(fixture, 'laravel/docker/entrypoint.sh'), 0o755);
    mkdirSync(join(fixture, 'laravel/storage/framework/empty'), { recursive: true });
    file('README.md', 'outside Laravel');
    file('source.zip', 'previous archive');

    const result = run();

    expect(result.status).toBe(0);
    expect(entries()).toEqual(expect.arrayContaining([...source, 'storage/framework/empty/']));
    expect(entries().filter((entry) => ['README.md', 'source.zip', 'laravel/'].includes(entry))).toEqual([]);
    expect(execFileSync('unzip', ['-p', join(fixture, 'source.zip'), 'buildspec.yml'], { encoding: 'utf8' }))
      .toBe('source:buildspec.yml');

    const extracted = join(fixture, 'extracted');
    execFileSync('unzip', ['-q', join(fixture, 'source.zip'), '-d', extracted]);
    for (const path of ['artisan', 'docker/entrypoint.sh']) {
      expect(statSync(join(extracted, path)).mode & 0o777).toBe(0o755);
    }
    for (const path of [
      'bootstrap/cache', 'storage/logs', 'storage/framework/cache/data',
      'storage/framework/sessions', 'storage/framework/views',
      'storage/framework/testing', 'storage/app/private', 'storage/app/public',
    ]) {
      expect(statSync(join(extracted, path)).isDirectory()).toBe(true);
    }
  });

  test('excludes nested credentials, dependencies, SQLite, generated runtime state, and symlink targets', () => {
    file('laravel/buildspec.yml');
    file('laravel/.env.example', 'example');
    const excluded = [
      '.env', '.env.staging', '.env.local', '.env.production', '.env.backup',
      'packages/demo/.env.testing', '.env.secrets/credential', 'auth.json', 'packages/demo/auth.json',
      '.npmrc', '.netrc', '.pypirc', '.pgpass', '.my.cnf', '.htpasswd',
      'storage/oauth-private.key', 'storage/nested/private.key', 'certs/server.pem',
      'keys/server.p12', 'keys/server.pfx',
      'keys/id_rsa', 'keys/id_ed25519', '.aws/credentials', '.ssh/config',
      'vendor/autoload.php', 'packages/demo/vendor/autoload.php',
      'node_modules/dep/index.js', 'packages/demo/node_modules/dep/index.js',
      'database/database.sqlite', 'database/database.sqlite-wal',
      'database/database.sqlite-shm', 'database/test.sqlite3', 'database/local.db',
      'database/local.db-journal', 'database/local.db-wal', 'database/local.db-shm',
      'bootstrap/cache/config.php', 'storage/logs/laravel.log',
      'storage/framework/cache/data/ab/cached', 'storage/framework/cache/facade.php',
      'storage/framework/sessions/session', 'storage/framework/views/compiled.php',
      'storage/framework/testing/test-disk/file', 'storage/app/private/upload.txt',
      'storage/app/public/upload.txt', 'storage/pail/logs',
      'public/hot', 'public/build/manifest.json', '.git/config', 'packages/worktree/.git',
      '.phpunit.result.cache', '.phpunit.cache/test-results', '.phpactor.json',
      '.DS_Store', 'nested/.DS_Store', 'Thumbs.db', '.idea/workspace.xml',
      '.vscode/settings.json', 'Homestead.yaml', 'tests/Feature/LocalTest.php',
      'source.zip', 'nested/source.zip', 'imagedefinitions.json',
    ];
    for (const path of excluded) file(`laravel/${path}`, `secret:${path}`);
    file('private-outside/credential.txt', 'outside secret');
    symlinkSync(join(fixture, 'private-outside'), join(fixture, 'laravel/public/storage'));
    symlinkSync(join(fixture, 'private-outside'), join(fixture, 'laravel/linked-directory'));
    symlinkSync(join(fixture, 'private-outside/credential.txt'), join(fixture, 'laravel/linked-file'));

    const result = run();

    expect(result.status).toBe(0);
    const archivedFiles = entries().filter((entry) => !entry.endsWith('/'));
    expect(archivedFiles).toEqual(expect.arrayContaining(['buildspec.yml', '.env.example']));
    expect(archivedFiles.filter((entry) => excluded.includes(entry))).toEqual([]);
    expect(archivedFiles.some((entry) => /^(public\/storage|linked-directory|linked-file)/.test(entry))).toBe(false);
  });

  test('keeps the previous archive and removes temporary output when zip fails', () => {
    file('laravel/buildspec.yml');
    file('source.zip', 'previous complete archive');
    file('bin/zip', '#!/bin/bash\nfor arg in "$@"; do\n  case "$arg" in *.zip) printf partial > "$arg"; exit 12;; esac\ndone\nexit 12\n');
    chmodSync(join(fixture, 'bin/zip'), 0o755);
    mkdirSync(join(fixture, 'temp'));

    const result = run({ PATH: `${join(fixture, 'bin')}:${process.env.PATH}`, TMPDIR: join(fixture, 'temp') });

    expect(result.status).not.toBe(0);
    expect(existsSync(join(fixture, 'source.zip'))).toBe(true);
    expect(readFileSync(join(fixture, 'source.zip'), 'utf8')).toBe('previous complete archive');
    expect(readdirSync(join(fixture, 'temp'))).toEqual([]);
    expect(readdirSync(fixture).filter((entry) => entry.startsWith('.source-zip.'))).toEqual([]);
  });
});
