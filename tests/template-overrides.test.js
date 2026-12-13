import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runEntityCommand } from '../dist/cli/entity.js';
import { runNewCommand } from '../dist/cli/new.js';
import { runRegenerateCommand } from '../dist/cli/regenerate.js';
import { renderManifest, templateContext } from '../dist/templates/manifest.js';
import { TemplateEngine } from '../dist/templates/template-engine.js';
import { FileSystemService } from '../dist/utils/file-system.js';

const logger = { debug() {}, info() {}, success() {}, warn() {} };

const demoProject = {
  name: 'demo',
  packageName: 'com.example',
  entities: [],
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
};

async function writeTemplate(rootPath, relativePath, content) {
  const filePath = path.join(rootPath, relativePath);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, content);
  return filePath;
}

async function createWorkspace() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cleanstack-override-'));
  const workspace = path.join(root, 'workspace');
  await mkdir(workspace, { recursive: true });
  return { root, workspace };
}

/** Creates a project with `cleanstack new` before any override templates exist. */
async function generateProject(workspace) {
  await writeFile(
    path.join(workspace, 'cleanstack.config.json'),
    JSON.stringify({
      name: demoProject.name,
      packageName: demoProject.packageName,
      entities: [],
      options: {
        ...demoProject.options,
        frontend: true,
      },
    }),
  );
  await runNewCommand(['demo', '--yes', '--no-entities'], { cwd: workspace, logger });
  return path.join(workspace, 'demo');
}

test('cleanstack new applies a project-level single-file override', async () => {
  const { root, workspace } = await createWorkspace();
  try {
    const projectRoot = await generateProject(workspace);

    // The override is added after generation, so rerunning `new` picks it up.
    // Keeping the protected region lets the safe merge apply the new template.
    await writeTemplate(
      workspace,
      '.cleanstack/templates/spring-boot/root/README.md.hbs',
      [
        '# overridden README for {{pascalCase project.name}}',
        '',
        '<!-- <cleanstack:user-code id="readme.project-notes"> -->',
        '<!-- </cleanstack:user-code> -->',
      ].join('\n'),
    );
    await runNewCommand(['demo', '--yes', '--no-entities'], { cwd: workspace, logger });

    const readme = await readFile(path.join(projectRoot, 'demo-backend', 'README.md'), 'utf8');
    assert.match(readme, /# overridden README for Demo/);
    assert.match(readme, /<cleanstack:user-code id="readme.project-notes" checksum=/);
    // Every other file still comes from the built-in templates.
    assert.match(
      await readFile(path.join(projectRoot, 'demo-backend', 'pom.xml'), 'utf8'),
      /spring-boot-starter-data-jpa/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('cleanstack new applies versioned overlays and versioned partials for the selected toolchain', async () => {
  const { root, workspace } = await createWorkspace();
  try {
    await writeFile(
      path.join(workspace, 'cleanstack.config.json'),
      JSON.stringify({
        name: demoProject.name,
        packageName: demoProject.packageName,
        versions: { java: 17, springBoot: '3.5', angular: 20 },
        entities: [],
        options: {
          ...demoProject.options,
          frontend: true,
        },
      }),
    );
    await writeTemplate(
      workspace,
      '.cleanstack/templates/spring-boot/versions/spring-boot-3.5/root/README.md.hbs',
      '# versioned backend README\n\n{{> versioned-stack}}\n',
    );
    await writeTemplate(
      workspace,
      '.cleanstack/templates/partials/versions/spring-boot-3.5/versioned-stack.hbs',
      'Java {{toolchain.java.version}} on Spring Boot {{toolchain.springBoot.line}}\n',
    );
    await writeTemplate(
      workspace,
      '.cleanstack/templates/angular/versions/angular-20/root/README.md.hbs',
      '# versioned Angular README\n',
    );

    await runNewCommand(['demo', '--yes', '--no-entities'], { cwd: workspace, logger });
    const projectRoot = path.join(workspace, 'demo');

    const backendReadme = await readFile(
      path.join(projectRoot, 'demo-backend', 'README.md'),
      'utf8',
    );
    assert.match(backendReadme, /# versioned backend README/);
    assert.match(backendReadme, /Java 17 on Spring Boot 3\.5/);

    const frontendReadme = await readFile(path.join(projectRoot, 'demo-ui', 'README.md'), 'utf8');
    assert.match(frontendReadme, /# versioned Angular README/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('cleanstack entity applies a user-level single-file override', async () => {
  const { root, workspace } = await createWorkspace();
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  try {
    // Point the user override directory at a fixture location. Set both
    // variables so POSIX and Windows hosts resolve the same home.
    const home = path.join(root, 'home');
    await writeTemplate(
      home,
      '.cleanstack/templates/angular/src/app/models/Entity.ts.hbs',
      '// USER-OVERRIDE {{entity.className}}\nexport interface {{entity.className}}Custom {}\n',
    );
    process.env.HOME = home;
    process.env.USERPROFILE = home;

    const projectRoot = await generateProject(workspace);
    await mkdir(path.join(projectRoot, 'entities'), { recursive: true });
    await writeFile(
      path.join(projectRoot, 'entities', 'Product.yaml'),
      'name: Product\nfields:\n  - name: name\n    type: String\n',
    );

    await runEntityCommand(['Product'], { cwd: projectRoot, logger });

    const model = await readFile(
      path.join(projectRoot, 'demo-ui', 'src', 'app', 'models', 'product.ts'),
      'utf8',
    );
    assert.match(model, /USER-OVERRIDE Product/);
    assert.match(model, /export interface ProductCustom/);

    // Built-in templates still drive untouched files.
    const service = await readFile(
      path.join(projectRoot, 'demo-ui', 'src', 'app', 'services', 'product.service.ts'),
      'utf8',
    );
    assert.match(service, /export class ProductService/);
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousUserProfile;
    await rm(root, { recursive: true, force: true });
  }
});

test('cleanstack entity applies versioned overlays and partials from the stored toolchain', async () => {
  const { root, workspace } = await createWorkspace();
  try {
    await writeFile(
      path.join(workspace, 'cleanstack.config.json'),
      JSON.stringify({
        name: demoProject.name,
        packageName: demoProject.packageName,
        versions: { java: 21, springBoot: '4.1', angular: 20 },
        entities: [],
        options: {
          ...demoProject.options,
          frontend: true,
        },
      }),
    );
    await runNewCommand(['demo', '--yes', '--no-entities'], { cwd: workspace, logger });
    const projectRoot = path.join(workspace, 'demo');

    // Entity generation resolves project overrides from the generated project
    // root, so the versioned overlay lives inside .cleanstack/templates.
    await writeTemplate(
      projectRoot,
      '.cleanstack/templates/angular/versions/angular-20/src/app/models/Entity.ts.hbs',
      [
        '// ANGULAR-20-MODEL {{entity.className}}',
        '{{> entity-version-banner}}',
        'export interface {{entity.className}} {',
        '  id: string;',
        '}',
        '',
        '// <cleanstack:user-code id="model.{{entity.variableName}}.custom">',
        '// </cleanstack:user-code>',
        '',
      ].join('\n'),
    );
    await writeTemplate(
      projectRoot,
      '.cleanstack/templates/partials/versions/angular-20/entity-version-banner.hbs',
      '// rendered by the Angular {{toolchain.angular.major}} partial\n',
    );
    await mkdir(path.join(projectRoot, 'entities'), { recursive: true });
    await writeFile(
      path.join(projectRoot, 'entities', 'Product.yaml'),
      'name: Product\nfields:\n  - name: name\n    type: String\n',
    );

    await runEntityCommand(['Product', '--frontend'], { cwd: projectRoot, logger });

    const modelPath = path.join(projectRoot, 'demo-ui', 'src', 'app', 'models', 'product.ts');
    const model20 = await readFile(modelPath, 'utf8');
    assert.match(model20, /ANGULAR-20-MODEL Product/);
    assert.match(model20, /rendered by the Angular 20 partial/);

    await writeFile(
      modelPath,
      model20.replace(
        '// </cleanstack:user-code>',
        '  customAngularHook(): void {}\n// </cleanstack:user-code>',
      ),
    );

    // Changing majors must fall back to the shared template while preserving
    // the matching protected region.
    const metadataPath = path.join(projectRoot, '.cleanstack', 'project.json');
    const metadata = JSON.parse(await readFile(metadataPath, 'utf8'));
    metadata.config.versions = { java: 21, springBoot: '4.1', angular: 22 };
    await writeFile(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`);

    await runRegenerateCommand(['entity', 'Product', '--frontend'], { cwd: projectRoot, logger });

    const model22 = await readFile(modelPath, 'utf8');
    assert.doesNotMatch(model22, /ANGULAR-20-MODEL/);
    assert.match(model22, /export interface Product \{/);
    assert.match(model22, /name\?: string;/);
    assert.match(model22, /customAngularHook/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('regenerate applies a project-level override while protecting user code', async () => {
  const { root, workspace } = await createWorkspace();
  try {
    const projectRoot = await generateProject(workspace);
    const readmePath = path.join(projectRoot, 'demo-backend', 'README.md');

    // The override keeps the protected region so the safe merge can apply it.
    // Inside a generated project, `regenerate` resolves overrides from the
    // project's own `.cleanstack/templates` directory.
    await writeTemplate(
      projectRoot,
      '.cleanstack/templates/spring-boot/root/README.md.hbs',
      [
        '# overridden README',
        '',
        '<!-- <cleanstack:user-code id="readme.project-notes"> -->',
        'kept notes',
        '<!-- </cleanstack:user-code> -->',
      ].join('\n'),
    );

    await runRegenerateCommand([], { cwd: projectRoot, logger });

    const readme = await readFile(readmePath, 'utf8');
    assert.match(readme, /# overridden README/);
    assert.match(readme, /kept notes/);
    assert.match(readme, /<cleanstack:user-code id="readme.project-notes" checksum=/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a project-level manifest override replaces the file list of one set', async () => {
  const { root, workspace } = await createWorkspace();
  try {
    await writeTemplate(
      workspace,
      '.cleanstack/templates/spring-boot/override-only.hbs',
      'added by override: {{project.name}}\n',
    );
    await writeTemplate(
      workspace,
      '.cleanstack/templates/spring-boot/manifest.json',
      JSON.stringify({
        files: [{ template: 'override-only.hbs', destination: 'OVERRIDE.md' }],
      }),
    );

    const engine = new TemplateEngine({ projectRoot: workspace });
    const output = new FileSystemService({ rootDir: workspace });
    const written = await renderManifest(
      'spring-boot',
      demoProject,
      templateContext(demoProject),
      engine,
      output,
      { log: () => {} },
    );

    assert.ok(written.includes('OVERRIDE.md'));
    assert.match(
      await readFile(path.join(workspace, 'OVERRIDE.md'), 'utf8'),
      /added by override: demo/,
    );
    // The overridden manifest fully controls the file list, so files that the
    // pack author removed stay untouched.
    assert.ok(!written.includes('pom.xml'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a manifest override without a files array is rejected with its source', async () => {
  const { root, workspace } = await createWorkspace();
  try {
    await writeTemplate(
      workspace,
      '.cleanstack/templates/spring-boot/manifest.json',
      JSON.stringify({ files: 'not-an-array' }),
    );

    const engine = new TemplateEngine({ projectRoot: workspace });
    await assert.rejects(
      renderManifest(
        'spring-boot',
        demoProject,
        templateContext(demoProject),
        engine,
        new FileSystemService({ rootDir: workspace }),
        { log: () => {} },
      ),
      /must declare a "files" array/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
