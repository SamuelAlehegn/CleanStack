import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { TemplateEngine, TemplateNotFoundError } from '../dist/templates/template-engine.js';
import { UnsafePathError } from '../dist/utils/path-safety.js';

async function createFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cleanstack-template-engine-'));
  const projectRoot = path.join(root, 'project');
  const userTemplatesDir = path.join(root, 'user', '.cleanstack', 'templates');
  const builtInTemplatesDir = path.join(root, 'built-in');

  return {
    root,
    projectRoot,
    projectTemplatesDir: path.join(projectRoot, '.cleanstack', 'templates'),
    userTemplatesDir,
    builtInTemplatesDir,
    engine: (options = {}) =>
      new TemplateEngine({ projectRoot, userTemplatesDir, builtInTemplatesDir, ...options }),
    async write(directory, relativePath, content) {
      const filePath = path.join(directory, relativePath);
      await mkdir(path.dirname(filePath), { recursive: true });
      await writeFile(filePath, content);
      return filePath;
    },
    async cleanup() {
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('project templates override user and built-in templates', async () => {
  const fixture = await createFixture();
  try {
    await fixture.write(fixture.projectTemplatesDir, 'greeting.hbs', 'project {{name}}');
    await fixture.write(fixture.userTemplatesDir, 'greeting.hbs', 'user {{name}}');
    await fixture.write(fixture.builtInTemplatesDir, 'greeting.hbs', 'built-in {{name}}');

    assert.equal(await fixture.engine().render('greeting', { name: 'Ada' }), 'project Ada');
  } finally {
    await fixture.cleanup();
  }
});

test('falls back from project to user and built-in templates', async () => {
  const fixture = await createFixture();
  try {
    await fixture.write(fixture.userTemplatesDir, 'user-only.hbs', 'from user');
    await fixture.write(fixture.builtInTemplatesDir, 'built-in-only.hbs', 'from built-in');

    assert.equal(await fixture.engine().render('user-only', {}), 'from user');
    assert.equal(await fixture.engine().render('built-in-only', {}), 'from built-in');
  } finally {
    await fixture.cleanup();
  }
});

test('partial override replaces one file and leaves siblings on the built-in root', async () => {
  const fixture = await createFixture();
  try {
    await fixture.write(fixture.builtInTemplatesDir, 'one.hbs', 'built-in one');
    await fixture.write(fixture.builtInTemplatesDir, 'two.hbs', 'built-in two');
    // Override only "one"; "two" is untouched.
    await fixture.write(fixture.projectTemplatesDir, 'one.hbs', 'project one');

    const engine = fixture.engine();
    assert.equal(await engine.render('one', {}), 'project one');
    assert.equal(await engine.render('two', {}), 'built-in two');

    const one = await engine.resolve('one');
    assert.equal(one.location, 'project');
    const two = await engine.resolve('two');
    assert.equal(two.location, 'built-in');
  } finally {
    await fixture.cleanup();
  }
});

test('resolve reports each location exactly once without rendering', async () => {
  const fixture = await createFixture();
  try {
    await fixture.write(fixture.userTemplatesDir, 'from-user.hbs', 'user');
    const engine = fixture.engine();

    const user = await engine.resolve('from-user');
    assert.equal(user.location, 'user');
    assert.equal(path.basename(user.rootDir), 'templates');
    assert.equal(user.filePath, path.join(fixture.userTemplatesDir, 'from-user.hbs'));
  } finally {
    await fixture.cleanup();
  }
});

test('loads partials and applies the same location priority', async () => {
  const fixture = await createFixture();
  try {
    await fixture.write(fixture.projectTemplatesDir, 'page.hbs', '{{> header}}');
    await fixture.write(fixture.projectTemplatesDir, 'partials/header.hbs', 'project header');
    await fixture.write(fixture.userTemplatesDir, 'partials/header.hbs', 'user header');
    await fixture.write(fixture.builtInTemplatesDir, 'partials/header.hbs', 'built-in header');

    assert.equal(await fixture.engine().render('page', {}), 'project header');
  } finally {
    await fixture.cleanup();
  }
});

test('registers naming, pluralization, comparison, and JSON helpers', async () => {
  const fixture = await createFixture();
  try {
    await fixture.write(
      fixture.builtInTemplatesDir,
      'helpers.hbs',
      '{{camelCase "HTTP response_code"}}|{{pascalCase "user profile"}}|{{pluralize "category"}}|{{pluralize 2 "entity"}}|{{#if (eq value "ok")}}yes{{/if}}|{{#if (or (eq value "no") (eq value "ok"))}}match{{/if}}|{{json payload}}|{{packagePath "com.acme.shop"}}|{{humanize "createdAt"}}|{{#if (isJavaBaseImport "java.time.Instant")}}base{{/if}}|{{#if (isJavaBaseImport "java.sql.Timestamp")}}sql{{/if}}|{{#if (isJavaBaseImport "java.net.http.HttpClient")}}http{{/if}}|{{#if (hasJavaBaseImport imports)}}has-base{{else}}no-base{{/if}}|{{#if (hasJavaBaseImport noImports)}}bad{{else}}empty-other{{/if}}',
    );

    const output = await fixture.engine().render('helpers', {
      value: 'ok',
      payload: { active: true },
      imports: ['java.sql.Date', 'java.time.Instant'],
      noImports: [],
    });
    assert.equal(
      output,
      'httpResponseCode|UserProfile|categories|entities|yes|match|{\n  "active": true\n}|com/acme/shop|Created at|base|||has-base|empty-other',
    );
  } finally {
    await fixture.cleanup();
  }
});

test('renders code without HTML-escaping template values', async () => {
  const fixture = await createFixture();
  try {
    await fixture.write(
      fixture.builtInTemplatesDir,
      'code.hbs',
      'class {{name}} { boolean ready = {{a}} && {{b}}; }',
    );

    const output = await fixture.engine().render('code', { name: 'A&B', a: true, b: false });
    assert.equal(output, 'class A&B { boolean ready = true && false; }');
  } finally {
    await fixture.cleanup();
  }
});

test('reuses compiled templates and recompiles them after an edit', async () => {
  const fixture = await createFixture();
  try {
    const templatePath = await fixture.write(
      fixture.builtInTemplatesDir,
      'greeting.hbs',
      'Hello {{name}}',
    );
    const engine = fixture.engine();

    assert.equal(await engine.render('greeting', { name: 'Ada' }), 'Hello Ada');
    assert.equal(await engine.render('greeting', { name: 'Grace' }), 'Hello Grace');

    await writeFile(templatePath, 'Hi {{name}}');
    assert.equal(await engine.render('greeting', { name: 'Ada' }), 'Hi Ada');

    // Explicit invalidation also drops partials and helpers.
    engine.clearCache();
    assert.equal(await engine.render('greeting', { name: 'Ada' }), 'Hi Ada');
  } finally {
    await fixture.cleanup();
  }
});

test('does not write rendered output to disk', async () => {
  const fixture = await createFixture();
  try {
    const templatePath = await fixture.write(
      fixture.projectTemplatesDir,
      'preview.hbs',
      'Hello {{name}}',
    );

    assert.equal(await fixture.engine().render('preview', { name: 'Grace' }), 'Hello Grace');
    assert.equal(await readFile(templatePath, 'utf8'), 'Hello {{name}}');
  } finally {
    await fixture.cleanup();
  }
});

test('version overlays win over shared templates in runtime-before-language order', async () => {
  const fixture = await createFixture();
  try {
    await fixture.write(
      fixture.builtInTemplatesDir,
      'spring-boot/versions/spring-boot-4.1/build/pom.xml.hbs',
      'runtime overlay',
    );
    await fixture.write(
      fixture.builtInTemplatesDir,
      'spring-boot/versions/java-21/build/pom.xml.hbs',
      'language overlay',
    );
    await fixture.write(fixture.builtInTemplatesDir, 'spring-boot/build/pom.xml.hbs', 'shared');
    await fixture.write(
      fixture.builtInTemplatesDir,
      'spring-boot/versions/java-21/build/build.gradle.kts.hbs',
      'language only',
    );
    await fixture.write(
      fixture.builtInTemplatesDir,
      'spring-boot/build/build.gradle.kts.hbs',
      'shared gradle',
    );
    await fixture.write(
      fixture.builtInTemplatesDir,
      'spring-boot/root/README.md.hbs',
      'shared readme',
    );

    const engine = fixture.engine({ variants: ['spring-boot-4.1', 'java-21'] });
    assert.equal(await engine.render('spring-boot/build/pom.xml.hbs', {}), 'runtime overlay');
    assert.equal(
      await engine.render('spring-boot/build/build.gradle.kts.hbs', {}),
      'language only',
    );
    assert.equal(await engine.render('spring-boot/root/README.md.hbs', {}), 'shared readme');

    const runtime = await engine.resolve('spring-boot/build/pom.xml.hbs');
    assert.equal(runtime.variant, 'spring-boot-4.1');
    assert.equal(
      runtime.filePath,
      path.join(
        fixture.builtInTemplatesDir,
        'spring-boot/versions/spring-boot-4.1/build/pom.xml.hbs',
      ),
    );

    const language = await engine.resolve('spring-boot/build/build.gradle.kts.hbs');
    assert.equal(language.variant, 'java-21');

    const shared = await engine.resolve('spring-boot/root/README.md.hbs');
    assert.equal(shared.variant, undefined);
    assert.equal(shared.location, 'built-in');
  } finally {
    await fixture.cleanup();
  }
});

test('a project shared template beats a user version overlay', async () => {
  const fixture = await createFixture();
  try {
    await fixture.write(
      fixture.projectTemplatesDir,
      'spring-boot/root/README.md.hbs',
      'project shared',
    );
    await fixture.write(
      fixture.userTemplatesDir,
      'spring-boot/versions/spring-boot-4.1/root/README.md.hbs',
      'user versioned',
    );
    await fixture.write(
      fixture.builtInTemplatesDir,
      'spring-boot/versions/spring-boot-4.1/root/README.md.hbs',
      'built-in versioned',
    );

    const engine = fixture.engine({ variants: ['spring-boot-4.1', 'java-21'] });
    assert.equal(await engine.render('spring-boot/root/README.md.hbs', {}), 'project shared');
    const resolved = await engine.resolve('spring-boot/root/README.md.hbs');
    assert.equal(resolved.location, 'project');
    assert.equal(resolved.variant, undefined);
  } finally {
    await fixture.cleanup();
  }
});

test('versioned partials follow variant order and the override chain', async () => {
  const fixture = await createFixture();
  try {
    await fixture.write(fixture.builtInTemplatesDir, 'page.hbs', '{{> header}}');
    await fixture.write(
      fixture.builtInTemplatesDir,
      'partials/versions/spring-boot-4.1/header.hbs',
      'runtime header',
    );
    await fixture.write(
      fixture.builtInTemplatesDir,
      'partials/versions/java-21/header.hbs',
      'language header',
    );
    await fixture.write(fixture.builtInTemplatesDir, 'partials/header.hbs', 'shared header');

    assert.equal(
      await fixture.engine({ variants: ['spring-boot-4.1', 'java-21'] }).render('page', {}),
      'runtime header',
    );

    // Within a root, a versioned partial beats the shared one.
    await fixture.write(
      fixture.builtInTemplatesDir,
      'partials/versions/java-21/only-language.hbs',
      'language only',
    );
    await fixture.write(fixture.builtInTemplatesDir, 'partials/only-language.hbs', 'shared');
    await fixture.write(fixture.builtInTemplatesDir, 'page2.hbs', '{{> only-language}}');
    assert.equal(
      await fixture.engine({ variants: ['spring-boot-4.1', 'java-21'] }).render('page2', {}),
      'language only',
    );

    // Project shared still beats user versioned, matching template precedence.
    await fixture.write(
      fixture.userTemplatesDir,
      'partials/versions/spring-boot-4.1/project-header.hbs',
      'user versioned header',
    );
    await fixture.write(
      fixture.projectTemplatesDir,
      'partials/project-header.hbs',
      'project shared header',
    );
    await fixture.write(fixture.builtInTemplatesDir, 'page3.hbs', '{{> project-header}}');
    assert.equal(
      await fixture.engine({ variants: ['spring-boot-4.1', 'java-21'] }).render('page3', {}),
      'project shared header',
    );
  } finally {
    await fixture.cleanup();
  }
});

test('derives overlays from versions and exposes version context to templates', async () => {
  const fixture = await createFixture();
  try {
    await fixture.write(
      fixture.builtInTemplatesDir,
      'spring-boot/versions/spring-boot-3.5/root/version.txt.hbs',
      '{{versions.springBoot}}|{{toolchain.springBoot.version}}|{{versions.java}}',
    );
    await fixture.write(
      fixture.builtInTemplatesDir,
      'angular/versions/angular-20/src/version.txt.hbs',
      '{{toolchain.angular.major}}',
    );
    await fixture.write(
      fixture.builtInTemplatesDir,
      'project/versions/spring-boot-3.5/overlay.txt.hbs',
      'project overlay',
    );
    await fixture.write(fixture.builtInTemplatesDir, 'project/overlay.txt.hbs', 'project shared');

    const engine = fixture.engine({ versions: { java: 17, springBoot: '3.5', angular: 20 } });
    assert.equal(await engine.render('spring-boot/root/version.txt.hbs', {}), '3.5|3.5.6|17');
    assert.equal(await engine.render('angular/src/version.txt.hbs', {}), '20');
    // The project pack has no version dimension; only shared templates apply.
    assert.equal(await engine.render('project/overlay.txt.hbs', {}), 'project shared');
  } finally {
    await fixture.cleanup();
  }
});

test('rejects overlay tags that are not portable path segments', async () => {
  const fixture = await createFixture();
  try {
    assert.throws(
      () => fixture.engine({ variants: ['../escape'] }),
      /Invalid template variant "\.\.\/escape"/,
    );
    assert.throws(
      () => fixture.engine({ variants: ['spring-boot-4.1/extra'] }),
      /must not contain path separators/,
    );
  } finally {
    await fixture.cleanup();
  }
});

test('missing templates report every searched location', async () => {
  const fixture = await createFixture();
  try {
    await assert.rejects(fixture.engine().render('missing', {}), (error) => {
      assert.ok(error instanceof TemplateNotFoundError);
      assert.match(error.message, /Template "missing" was not found/);
      assert.equal(error.searchedPaths.length, 3);
      assert.match(error.message, /project[\\/]\.cleanstack[\\/]templates/);
      return true;
    });
  } finally {
    await fixture.cleanup();
  }
});

test('rejects traversal paths', async () => {
  const fixture = await createFixture();
  try {
    await assert.rejects(fixture.engine().render('../outside', {}), /must be a relative path/);
  } finally {
    await fixture.cleanup();
  }
});

test('refuses to read templates through symlinks that escape the root', async (t) => {
  if (process.platform === 'win32') {
    t.skip('Creating symlinks requires elevated privileges on Windows.');
    return;
  }

  const fixture = await createFixture();
  try {
    const outsideDirectory = path.join(fixture.root, 'outside');
    await fixture.write(outsideDirectory, 'secret.hbs', 'secret');
    await mkdir(fixture.projectTemplatesDir, { recursive: true });
    await symlink(
      path.join(outsideDirectory, 'secret.hbs'),
      path.join(fixture.projectTemplatesDir, 'secret.hbs'),
    );

    await assert.rejects(fixture.engine().render('secret', {}), UnsafePathError);
  } finally {
    await fixture.cleanup();
  }
});
