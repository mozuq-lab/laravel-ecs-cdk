import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

interface Buildspec {
  phases: Record<'pre_build' | 'build' | 'post_build', { commands: string[] }>;
}

interface DockerState {
  images: Record<string, string>;
  pushes: Array<{ image: string; imageId: string }>;
  calls: Array<{ command: string; args: string[] }>;
}

const repository = '123456789012.dkr.ecr.ap-northeast-1.amazonaws.com/laravel';
const buildspec = parse(readFileSync(resolve(__dirname, '../../laravel/buildspec.yml'), 'utf8')) as Buildspec;

describe('CodeBuild buildspec execution', () => {
  let fixture: string;

  beforeEach(() => {
    fixture = mkdtempSync(join(tmpdir(), 'buildspec-test-'));
    mkdirSync(join(fixture, 'bin'));
    writeFileSync(join(fixture, 'bin/aws'), '#!/bin/bash\nprintf "%s\\n" test-ecr-password\n');
    chmodSync(join(fixture, 'bin/aws'), 0o755);
    // AWS と Docker だけを代替し、YAML、shell、失敗伝播、成果物書き込みは実処理を使う。
    writeFileSync(join(fixture, 'bin/docker'), `#!/usr/bin/env node
const fs = require('node:fs');
const state = JSON.parse(fs.readFileSync(process.env.DOCKER_STATE, 'utf8'));
const [command, ...args] = process.argv.slice(2);
state.calls.push({ command, args });
function finish(code) {
  fs.writeFileSync(process.env.DOCKER_STATE, JSON.stringify(state));
  process.exit(code);
}
function valid(image) {
  return /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(image.slice(image.lastIndexOf(':') + 1));
}
if (command === 'build') {
  if (process.env.FAIL_BUILD === '1') finish(23);
  const tagIndex = args.findIndex(arg => arg === '-t' || arg === '--tag');
  const image = args[tagIndex + 1];
  if (tagIndex < 0 || !valid(image)) finish(125);
  state.images[image] = 'built-image-' + process.env.CODEBUILD_BUILD_NUMBER;
} else if (command === 'tag') {
  if (!state.images[args[0]] || !valid(args[1])) finish(125);
  state.images[args[1]] = state.images[args[0]];
} else if (command === 'push') {
  if (!state.images[args[0]] || !valid(args[0])) finish(125);
  state.pushes.push({ image: args[0], imageId: state.images[args[0]] });
} else if (command !== 'login') {
  finish(125);
}
finish(0);
`);
    chmodSync(join(fixture, 'bin/docker'), 0o755);
    // 同名の古いイメージが残っていても、失敗したビルドから公開させない。
    writeFileSync(join(fixture, 'docker-state.json'), JSON.stringify({
      images: {
        [`${repository}:latest`]: 'stale-latest',
        [`${repository}:abc1234`]: 'stale-source-revision',
        [`${repository}:build-42`]: 'stale-build-42',
      },
      pushes: [], calls: [],
    } satisfies DockerState));
  });

  afterEach(() => rmSync(fixture, { recursive: true, force: true }));

  function execute(sourceVersion: string, buildNumber: string, failBuild = false) {
    const phase = (name: keyof Buildspec['phases']) => buildspec.phases[name].commands.join('\n');
    // CodeBuild 0.2 は pre_build の変数を維持し、ビルド失敗時も
    // CODEBUILD_BUILD_SUCCEEDING=0 で post_build を実行する。
    return spawnSync('bash', ['-c', `
set -e
${phase('pre_build')}
set +e
(set -e
${phase('build')}
)
build_status=$?
if [ "$build_status" -eq 0 ]; then
  export CODEBUILD_BUILD_SUCCEEDING=1
else
  export CODEBUILD_BUILD_SUCCEEDING=0
fi
set -e
${phase('post_build')}
exit "$build_status"
`], {
      cwd: fixture,
      env: {
        ...process.env,
        PATH: `${join(fixture, 'bin')}:${process.env.PATH}`,
        AWS_ACCOUNT_ID: '123456789012', AWS_DEFAULT_REGION: 'ap-northeast-1',
        IMAGE_REPO_NAME: 'laravel', CODEBUILD_RESOLVED_SOURCE_VERSION: sourceVersion,
        CODEBUILD_BUILD_NUMBER: buildNumber, CODEBUILD_BUILD_SUCCEEDING: '1',
        DOCKER_STATE: join(fixture, 'docker-state.json'), FAIL_BUILD: failBuild ? '1' : '0',
      },
      encoding: 'utf8',
    });
  }

  function state(): DockerState {
    return JSON.parse(readFileSync(join(fixture, 'docker-state.json'), 'utf8'));
  }

  test.each([
    ['+bad/id', '42', `${repository}:build-42`],
    ['S3/revision+opaque==', '77', `${repository}:build-77`],
    ['validtag', '103', `${repository}:build-103`],
  ])('builds and publishes an AMD64 image independently of S3 revision %s', (version, number, imageUri) => {
    const result = execute(version, number);

    expect(result.status).toBe(0);
    const build = state().calls.find((call) => call.command === 'build');
    expect(build?.args).toEqual(['--platform', 'linux/amd64', '-t', imageUri, '.']);
    expect(state().pushes).toEqual([
      { image: imageUri, imageId: `built-image-${number}` },
      { image: `${repository}:latest`, imageId: `built-image-${number}` },
    ]);
    expect(JSON.parse(readFileSync(join(fixture, 'imagedefinitions.json'), 'utf8')))
      .toEqual([{ name: 'web', imageUri }]);
  });

  test('a failed build publishes no stale image or image definitions', () => {
    writeFileSync(join(fixture, 'imagedefinitions.json'), '[{"name":"web","imageUri":"stale"}]');

    const result = execute('abc1234567', '42', true);

    expect(result.status).not.toBe(0);
    expect(state().pushes).toEqual([]);
    expect(existsSync(join(fixture, 'imagedefinitions.json'))).toBe(false);
  });
});
