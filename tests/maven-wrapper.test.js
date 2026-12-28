import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { BUILT_IN_TEMPLATE_ROOT, TemplateEngine } from '../dist/templates/template-engine.js';

const execFileAsync = promisify(execFile);

test('generated Maven wrappers retry transient download failures', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cleanstack-wrapper-render-'));
  try {
    const engine = new TemplateEngine({
      projectRoot: root,
      builtInTemplatesDir: BUILT_IN_TEMPLATE_ROOT,
    });

    const unixWrapper = await engine.render('spring-boot/build/mvnw.hbs', {});
    assert.match(unixWrapper, /MVNW_DOWNLOAD_ATTEMPTS/);
    assert.match(unixWrapper, /download_with_retries wget/);
    assert.match(unixWrapper, /download_with_retries curl/);
    assert.match(unixWrapper, /retrying in/);

    const windowsWrapper = await engine.render('spring-boot/build/mvnw.cmd.hbs', {});
    assert.match(windowsWrapper, /MVNW_DOWNLOAD_ATTEMPTS/);
    assert.match(windowsWrapper, /Download failed \(attempt/);
    assert.match(windowsWrapper, /Start-Sleep/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test(
  'mvnw retries a failed wget before giving up',
  { skip: process.platform === 'win32' ? 'POSIX wrapper only' : false },
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'cleanstack-wrapper-retry-'));
    try {
      const backend = path.join(root, 'backend');
      const wrapperDir = path.join(backend, '.mvn', 'wrapper');
      await mkdir(wrapperDir, { recursive: true });
      await writeFile(
        path.join(wrapperDir, 'maven-wrapper.properties'),
        'distributionUrl=https://example.invalid/apache-maven-3.9.9-bin.zip\n',
      );

      const engine = new TemplateEngine({
        projectRoot: root,
        builtInTemplatesDir: BUILT_IN_TEMPLATE_ROOT,
      });
      await writeFile(
        path.join(backend, 'mvnw'),
        await engine.render('spring-boot/build/mvnw.hbs', {}),
      );
      await chmod(path.join(backend, 'mvnw'), 0o755);

      const stubBin = path.join(root, 'bin');
      const countFile = path.join(root, 'wget-count');
      await mkdir(stubBin, { recursive: true });
      await writeFile(
        path.join(stubBin, 'wget'),
        [
          '#!/bin/sh',
          `count_file='${countFile.replaceAll("'", "'\\''")}'`,
          'count=$(cat "$count_file" 2>/dev/null || echo 0)',
          'count=$((count + 1))',
          'printf %s\\\\n "$count" > "$count_file"',
          'echo "stub wget: simulated network failure" >&2',
          'exit 1',
          '',
        ].join('\n'),
      );
      await chmod(path.join(stubBin, 'wget'), 0o755);

      await assert.rejects(
        execFileAsync(path.join(backend, 'mvnw'), ['-v'], {
          cwd: backend,
          env: {
            ...process.env,
            HOME: path.join(root, 'home'),
            MVNW_DOWNLOAD_ATTEMPTS: '2',
            PATH: `${stubBin}${path.delimiter}${process.env.PATH}`,
          },
          timeout: 30 * 1000,
        }),
        (error) => {
          const output = `${error.stdout ?? ''}\n${error.stderr ?? ''}`;
          assert.match(output, /Download failed \(attempt 1 of 2\)/);
          assert.match(output, /wget: Failed to fetch/);
          return true;
        },
      );

      assert.equal(await readFile(countFile, 'utf8'), '2\n');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
