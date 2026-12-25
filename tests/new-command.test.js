import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runNewCommand } from '../dist/cli/new.js';

const logger = { debug() {}, info() {}, success() {}, warn() {} };

async function createProject(
  cwd,
  args,
  entities = [
    {
      name: 'Product',
      fields: [{ name: 'name', type: 'String', required: true }],
    },
  ],
) {
  await writeFile(
    path.join(cwd, 'cleanstack.config.json'),
    JSON.stringify({
      name: 'configured-name',
      packageName: 'com.example',
      entities,
      options: {
        backend: true,
        frontend: false,
        database: 'h2',
        auth: 'none',
        buildTool: 'maven',
        docker: false,
        dryRun: false,
        outputDir: '.',
      },
    }),
  );
  await runNewCommand(args, { cwd, logger });
}

test('generates configured entities by default when prompts are skipped', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'cleanstack-new-entities-'));
  try {
    await createProject(cwd, ['demo', '--yes']);

    const generated = path.join(
      cwd,
      'demo',
      'demo-backend',
      'src/main/java/com/example/domain/Product.java',
    );
    assert.match(await readFile(generated, 'utf8'), /@Entity/);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('--migrations liquibase and --seed generate changelogs with seed data', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'cleanstack-new-liquibase-'));
  try {
    await createProject(cwd, ['demo', '--yes', '--migrations', 'liquibase', '--seed']);

    const changelogRoot = path.join(cwd, 'demo', 'demo-backend', 'src/main/resources/db/changelog');
    const create = await readFile(
      path.join(changelogRoot, 'changes', 'V2__create_products_table.xml'),
      'utf8',
    );
    assert.match(create, /<createTable tableName="products">/);
    assert.match(
      await readFile(path.join(changelogRoot, 'db.changelog-master.xml'), 'utf8'),
      /includeAll path="changes"/,
    );
    const seed = await readFile(
      path.join(changelogRoot, 'changes', 'V3__seed_products.xml'),
      'utf8',
    );
    assert.match(seed, /<insert tableName="products">/);
    assert.match(seed, /Sample Product/);

    const metadata = JSON.parse(
      await readFile(path.join(cwd, 'demo', '.cleanstack', 'project.json'), 'utf8'),
    );
    assert.equal(metadata.config.options.migrationTool, 'liquibase');
    assert.equal(metadata.config.options.seed, true);

    await assert.rejects(
      readFile(
        path.join(
          cwd,
          'demo',
          'demo-backend',
          'src/main/resources/db/migration/V2__create_products_table.sql',
        ),
      ),
      { code: 'ENOENT' },
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('toolchain flags flow into build files, metadata, and the pre-generation summary', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'cleanstack-new-versions-'));
  const messages = [];
  const recordingLogger = {
    debug() {},
    info(message) {
      messages.push(message);
    },
    success() {},
    warn() {},
  };
  try {
    await runNewCommand(
      ['demo', '--yes', '--no-entities', '--java', '17', '--spring-boot', '3.5', '--angular', '20'],
      { cwd, logger: recordingLogger },
    );

    const pom = await readFile(path.join(cwd, 'demo', 'demo-backend', 'pom.xml'), 'utf8');
    assert.match(pom, /<version>3\.5\.6<\/version>/);
    assert.match(pom, /<java\.version>17<\/java\.version>/);
    assert.match(pom, /<artifactId>spring-boot-starter-web<\/artifactId>/);
    assert.doesNotMatch(pom, /spring-boot-starter-webmvc/);
    assert.match(pom, /<artifactId>flyway-core<\/artifactId>/);
    assert.match(pom, /<springdoc\.version>2\.8\.13<\/springdoc\.version>/);

    const packageJson = JSON.parse(
      await readFile(path.join(cwd, 'demo', 'demo-ui', 'package.json'), 'utf8'),
    );
    assert.equal(packageJson.dependencies['@angular/core'], '^20.3.0');
    assert.equal(packageJson.engines.node, '^20.19.0 || ^22.12.0 || >=24.0.0');
    assert.equal(packageJson.devDependencies.typescript, '~5.9.2');
    assert.ok(packageJson.devDependencies.karma);
    assert.equal(packageJson.devDependencies.vitest, undefined);
    assert.equal(packageJson.scripts.test, 'ng test');

    const angularJson = JSON.parse(
      await readFile(path.join(cwd, 'demo', 'demo-ui', 'angular.json'), 'utf8'),
    );
    assert.equal(angularJson.projects['demo-ui'].architect.test.builder, '@angular/build:karma');
    assert.match(
      await readFile(path.join(cwd, 'demo', 'demo-ui', 'tsconfig.spec.json'), 'utf8'),
      /"jasmine"/,
    );
    assert.match(
      await readFile(path.join(cwd, 'demo', 'demo-ui', 'src/app/app.config.ts'), 'utf8'),
      /provideZonelessChangeDetection\(\)/,
    );

    const metadata = JSON.parse(
      await readFile(path.join(cwd, 'demo', '.cleanstack', 'project.json'), 'utf8'),
    );
    assert.deepEqual(metadata.config.versions, { java: 17, springBoot: '3.5', angular: 20 });

    assert.ok(messages.includes('Toolchain'));
    assert.ok(messages.some((message) => /Java\s+17/.test(message)));
    assert.ok(messages.some((message) => /Spring Boot\s+3\.5\.6/.test(message)));
    assert.ok(messages.some((message) => /Angular\s+20/.test(message)));
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('config versions drive generation and invalid combinations fail before writing', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'cleanstack-new-version-config-'));
  const configPath = path.join(cwd, 'cleanstack.config.json');
  const baseConfig = {
    name: 'configured-name',
    packageName: 'com.example',
    options: {
      backend: true,
      frontend: true,
      database: 'h2',
      auth: 'none',
      buildTool: 'maven',
      docker: false,
      dryRun: false,
      outputDir: '.',
    },
  };
  try {
    await writeFile(
      configPath,
      JSON.stringify({
        ...baseConfig,
        versions: { java: 'lts', springBoot: 'lts', angular: 21 },
      }),
    );
    await runNewCommand(['demo', '--yes', '--no-entities'], { cwd, logger });

    const pom = await readFile(path.join(cwd, 'demo', 'demo-backend', 'pom.xml'), 'utf8');
    assert.match(pom, /<version>4\.0\.6<\/version>/);
    assert.match(pom, /<java\.version>21<\/java\.version>/);
    const packageJson = JSON.parse(
      await readFile(path.join(cwd, 'demo', 'demo-ui', 'package.json'), 'utf8'),
    );
    assert.equal(packageJson.dependencies['@angular/core'], '^21.2.0');
    assert.equal(packageJson.devDependencies.typescript, '~5.9.2');
    assert.ok(packageJson.devDependencies.vitest);
    assert.equal(packageJson.devDependencies.karma, undefined);

    const angularJson = JSON.parse(
      await readFile(path.join(cwd, 'demo', 'demo-ui', 'angular.json'), 'utf8'),
    );
    assert.equal(
      angularJson.projects['demo-ui'].architect.test.builder,
      '@angular/build:unit-test',
    );
    assert.match(
      await readFile(path.join(cwd, 'demo', 'demo-ui', 'tsconfig.spec.json'), 'utf8'),
      /"vitest\/globals"/,
    );
    assert.doesNotMatch(
      await readFile(path.join(cwd, 'demo', 'demo-ui', 'src/app/app.config.ts'), 'utf8'),
      /provideZonelessChangeDetection/,
    );
    const metadata = JSON.parse(
      await readFile(path.join(cwd, 'demo', '.cleanstack', 'project.json'), 'utf8'),
    );
    assert.deepEqual(metadata.config.versions, { java: 21, springBoot: '4.0', angular: 21 });

    await writeFile(
      configPath,
      JSON.stringify({ ...baseConfig, versions: { java: 17, springBoot: '4.1' } }),
    );
    await assert.rejects(
      runNewCommand(['ghost', '--yes', '--no-entities'], { cwd, logger }),
      /Spring Boot 4\.1 does not support Java 17/,
    );
    await assert.rejects(readFile(path.join(cwd, 'ghost')), { code: 'ENOENT' });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('--no-entities skips configured entities', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'cleanstack-new-no-entities-'));
  try {
    await createProject(cwd, ['demo', '--yes', '--no-entities']);

    const generated = path.join(
      cwd,
      'demo',
      'demo-backend',
      'src/main/java/com/example/domain/Product.java',
    );
    await assert.rejects(readFile(generated, 'utf8'), { code: 'ENOENT' });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('team defaults suppress prompts for provided settings', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'cleanstack-new-team-defaults-'));
  try {
    await writeFile(
      path.join(cwd, '.cleanstackrc.yml'),
      [
        'packageName: com.team',
        'options:',
        '  database: h2',
        '  auth: none',
        '  buildTool: maven',
        '  frontend: false',
        '  docker: false',
        '',
      ].join('\n'),
    );

    // No --yes: the command must not prompt for settings the team file provides.
    await runNewCommand(['demo', '--no-entities'], { cwd, logger });

    const application = path.join(
      cwd,
      'demo',
      'demo-backend',
      'src/main/resources/application.yml',
    );
    assert.match(await readFile(application, 'utf8'), /jdbc:h2/);
    await assert.rejects(readFile(path.join(cwd, 'demo', 'demo-ui', 'package.json'), 'utf8'), {
      code: 'ENOENT',
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('generates Angular CRUD pages and routes for configured entities', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'cleanstack-new-angular-entities-'));
  try {
    await writeFile(
      path.join(cwd, 'cleanstack.config.json'),
      JSON.stringify({
        name: 'configured-name',
        packageName: 'com.example',
        entities: [
          {
            name: 'Product',
            fields: [{ name: 'name', type: 'String', required: true, maxLength: 120 }],
          },
        ],
        options: {
          backend: true,
          frontend: true,
          database: 'h2',
          auth: 'none',
          buildTool: 'maven',
          docker: false,
          dryRun: false,
          outputDir: '.',
        },
      }),
    );
    await runNewCommand(['demo', '--yes'], { cwd, logger });

    const uiRoot = path.join(cwd, 'demo', 'demo-ui', 'src', 'app');
    assert.match(await readFile(path.join(uiRoot, 'app.routes.ts'), 'utf8'), /path: 'products'/);
    assert.match(
      await readFile(path.join(uiRoot, 'models', 'product.ts'), 'utf8'),
      /export interface Product/,
    );
    assert.match(
      await readFile(path.join(uiRoot, 'services', 'product.service.ts'), 'utf8'),
      /export class ProductService/,
    );
    assert.match(
      await readFile(path.join(uiRoot, 'pages', 'products', 'list', 'list.component.ts'), 'utf8'),
      /export class ProductListComponent/,
    );
    assert.match(
      await readFile(
        path.join(uiRoot, 'pages', 'products', 'detail', 'detail.component.ts'),
        'utf8',
      ),
      /export class ProductDetailComponent/,
    );
    assert.match(
      await readFile(path.join(uiRoot, 'pages', 'products', 'form', 'form.component.ts'), 'utf8'),
      /export class ProductFormComponent/,
    );
    assert.match(
      await readFile(path.join(uiRoot, 'app.component.ts'), 'utf8'),
      /export class AppComponent/,
    );
    assert.match(
      await readFile(path.join(uiRoot, 'layout', 'app-layout', 'app-layout.component.ts'), 'utf8'),
      /export class AppLayoutComponent/,
    );
    assert.match(
      await readFile(path.join(uiRoot, 'app.routes.ts'), 'utf8'),
      /component: AppLayoutComponent/,
    );
    assert.match(await readFile(path.join(uiRoot, '..', 'styles.scss'), 'utf8'), /:root/);
    assert.match(
      await readFile(path.join(uiRoot, 'api', 'README.md'), 'utf8'),
      /cleanstack openapi/,
    );
    assert.match(
      await readFile(path.join(uiRoot, 'api', 'generated', '.gitkeep'), 'utf8'),
      /^\s*$/,
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('--entities handles a missing entities directory when no config entities exist', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'cleanstack-new-empty-entities-'));
  try {
    await createProject(cwd, ['demo', '--yes', '--entities'], []);
    assert.match(
      await readFile(path.join(cwd, 'demo', 'demo-backend', 'pom.xml'), 'utf8'),
      /spring-boot-starter-data-jpa/,
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('rerunning new preserves user code in protected regions', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'cleanstack-new-safe-'));
  try {
    await createProject(cwd, ['demo', '--yes', '--no-entities']);
    const servicePath = path.join(
      cwd,
      'demo',
      'demo-backend',
      'src/main/java/com/example/service/GreetingService.java',
    );
    const service = await readFile(servicePath, 'utf8');
    await writeFile(
      servicePath,
      service.replace(
        /(\r?\n)(\s*)\/\/ <\/cleanstack:user-code>/,
        '$1    public String customHook() { return "kept"; }$1$2// </cleanstack:user-code>',
      ),
    );

    await createProject(cwd, ['demo', '--yes', '--no-entities']);
    assert.match(await readFile(servicePath, 'utf8'), /customHook/);

    await createProject(cwd, ['demo', '--yes', '--no-entities', '--force']);
    assert.doesNotMatch(await readFile(servicePath, 'utf8'), /customHook/);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('rerunning new creates an update migration when configured fields change', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'cleanstack-new-update-migration-'));
  try {
    await createProject(cwd, ['demo', '--yes']);
    await createProject(
      cwd,
      ['demo', '--yes'],
      [
        {
          name: 'Product',
          fields: [
            { name: 'name', type: 'String', required: true },
            { name: 'sku', type: 'String' },
          ],
        },
      ],
    );

    const migrations = path.join(cwd, 'demo', 'demo-backend', 'src/main/resources/db/migration');
    const files = await readdir(migrations);
    const update = files.find((file) => file.startsWith('V3__update_products_add_sku'));
    assert.ok(update, `Expected an update migration, found: ${files.join(', ')}`);
    assert.match(await readFile(path.join(migrations, update), 'utf8'), /ADD COLUMN sku/);
    assert.equal(files.filter((file) => file.includes('__create_products_table')).length, 1);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('--dry-run reports changes without writing generated files', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'cleanstack-new-dry-run-'));
  try {
    await createProject(cwd, ['demo', '--yes', '--no-entities']);
    const servicePath = path.join(
      cwd,
      'demo',
      'demo-backend',
      'src/main/java/com/example/service/GreetingService.java',
    );
    const before = await readFile(servicePath, 'utf8');

    await createProject(cwd, ['demo', '--yes', '--no-entities', '--force', '--dry-run']);
    assert.equal(await readFile(servicePath, 'utf8'), before);

    await runNewCommand(['ghost', '--yes', '--no-entities', '--dry-run'], { cwd, logger });
    await assert.rejects(readFile(path.join(cwd, 'ghost')), { code: 'ENOENT' });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
