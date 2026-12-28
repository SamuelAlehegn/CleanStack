import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runNewCommand } from '../../dist/cli/new.js';
import {
  COMPATIBILITY_MATRIX,
  buildToolchainContext,
  getAngularRelease,
  getJavaRelease,
  getSpringBootRelease,
  resolveVersions,
} from '../../dist/core/versions.js';

export const REPOSITORY_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
);
export const GOLDEN_ROOT = path.join(REPOSITORY_ROOT, 'tests', 'fixtures', 'version-golden');

/** Logger that keeps generated project output out of the test report. */
export const SILENT_LOGGER = Object.freeze({
  debug() {},
  info() {},
  success() {},
  warn() {},
});

export const SAMPLE_PROJECT_NAME = 'sample-app';
export const SAMPLE_PACKAGE_NAME = 'com.acme.shop';

const UPDATE_SNAPSHOTS_HINT =
  'Run "npm run build", then "UPDATE_VERSION_SNAPSHOTS=1 node --test tests/version-snapshot.test.js" ' +
  '(see docs/version-testing.md for the PowerShell equivalent).';

/** Every supported backend row crossed with every supported Angular major. */
export function allSupportedCombinations() {
  const angularMajors = COMPATIBILITY_MATRIX.angular.map((release) => release.major);
  return COMPATIBILITY_MATRIX.springBoot.flatMap((release) =>
    release.java.flatMap((java) =>
      angularMajors.map((angular) => ({
        java,
        springBoot: release.line,
        angular,
      })),
    ),
  );
}

/** Resolved default, latest, and lts profiles without duplicate entries. */
export function keywordProfileCombinations() {
  const profiles = [
    ['default', COMPATIBILITY_MATRIX.defaults],
    ['latest', COMPATIBILITY_MATRIX.keywords.latest],
    ['lts', COMPATIBILITY_MATRIX.keywords.lts],
  ];
  const seen = new Set();
  return profiles
    .filter(([, versions]) => {
      const key = versionKey(versions);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map(([name, versions]) => ({ name, versions: resolveVersions(versions) }));
}

export function versionKey(versions) {
  return `${versions.java}-${versions.springBoot}-${versions.angular}`;
}

/**
 * Generates a project for one resolved toolchain into an isolated temporary
 * directory. Call `cleanup()` when finished unless the caller owns the root.
 */
export async function createVersionedProject({
  versions,
  projectName = SAMPLE_PROJECT_NAME,
  packageName = SAMPLE_PACKAGE_NAME,
  options = {},
}) {
  const resolved = resolveVersions(versions);
  const resolvedOptions = {
    database: 'h2',
    auth: 'none',
    buildTool: 'maven',
    docker: true,
    migrationTool: 'flyway',
    ...options,
  };
  const slug = versionKey(resolved);
  const root = await mkdtemp(path.join(os.tmpdir(), `cleanstack-version-${slug}-`));

  try {
    await mkdir(root, { recursive: true });
    await runNewCommand(
      [
        projectName,
        '--package',
        packageName,
        '--java',
        String(resolved.java),
        '--spring-boot',
        resolved.springBoot,
        '--angular',
        String(resolved.angular),
        '--db',
        resolvedOptions.database,
        '--auth',
        resolvedOptions.auth,
        '--build',
        resolvedOptions.buildTool,
        '--frontend',
        'angular',
        '--migrations',
        resolvedOptions.migrationTool,
        ...(resolvedOptions.docker ? ['--docker'] : []),
        '--yes',
        '--no-entities',
      ],
      { cwd: root, logger: SILENT_LOGGER },
    );
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }

  const backendName = `${projectName}-backend`;
  const frontendName = `${projectName}-ui`;
  const projectRoot = path.join(root, projectName);

  return {
    root,
    projectRoot,
    projectName,
    packageName,
    versions: resolved,
    options: resolvedOptions,
    toolchain: buildToolchainContext(resolved),
    backendRoot: path.join(projectRoot, backendName),
    frontendRoot: path.join(projectRoot, frontendName),
    backendName,
    frontendName,
    async cleanup() {
      await rm(root, { recursive: true, force: true });
    },
  };
}

/**
 * Asserts the files that must exist and the version markers that must match
 * the resolved toolchain. This is intentionally structural: it catches wrong
 * versions and missing files without running Maven, Gradle, or npm.
 */
export async function assertGeneratedProject(project) {
  const { versions, toolchain, options } = project;
  const javaRelease = getJavaRelease(versions.java);
  const springBootRelease = getSpringBootRelease(versions.springBoot);
  const angularRelease = getAngularRelease(versions.angular);
  const packageDirectory = project.packageName.replaceAll('.', path.sep);
  const applicationName = pascalCase(project.projectName) + 'Backend';

  const requiredFiles = [
    '.cleanstack/project.json',
    `${project.backendName}/src/main/java/${packageDirectory}/${applicationName}Application.java`,
    `${project.backendName}/src/main/java/${packageDirectory}/config/ApplicationConfig.java`,
    `${project.backendName}/src/main/java/${packageDirectory}/controller/GreetingController.java`,
    `${project.backendName}/src/main/java/${packageDirectory}/domain/Greeting.java`,
    `${project.backendName}/src/main/java/${packageDirectory}/service/GreetingService.java`,
    `${project.backendName}/src/main/resources/application.yml`,
    `${project.backendName}/src/main/resources/db/migration/V1__baseline.sql`,
    `${project.frontendName}/angular.json`,
    `${project.frontendName}/package.json`,
    `${project.frontendName}/src/app/app.config.ts`,
    `${project.frontendName}/src/app/app.routes.ts`,
    `${project.frontendName}/src/main.ts`,
    `${project.frontendName}/src/styles.scss`,
    `${project.frontendName}/tsconfig.app.json`,
    `${project.frontendName}/tsconfig.json`,
    `${project.frontendName}/tsconfig.spec.json`,
  ];

  if (options.buildTool === 'maven') {
    requiredFiles.push(`${project.backendName}/pom.xml`);
  } else {
    requiredFiles.push(
      `${project.backendName}/build.gradle.kts`,
      `${project.backendName}/settings.gradle.kts`,
    );
  }
  if (options.docker) requiredFiles.push(`${project.backendName}/Dockerfile`);

  for (const relativePath of requiredFiles) {
    await assertFile(path.join(project.projectRoot, relativePath));
  }

  const metadata = JSON.parse(await readProjectFile(project, '.cleanstack/project.json'));
  assert.deepEqual(metadata.config.versions, versions, 'project metadata versions');

  const buildFile =
    options.buildTool === 'maven'
      ? await readProjectFile(project, `${project.backendName}/pom.xml`)
      : await readProjectFile(project, `${project.backendName}/build.gradle.kts`);

  if (options.buildTool === 'maven') {
    assert.equal(
      capture(
        buildFile,
        /<artifactId>spring-boot-starter-parent<\/artifactId>\s*<version>([^<]+)<\/version>/,
      ),
      springBootRelease.version,
      'Spring Boot parent version',
    );
    assert.match(buildFile, new RegExp(`<java\\.version>${versions.java}</java\\.version>`));
    assert.match(
      buildFile,
      new RegExp(`<maven\\.compiler\\.release>${versions.java}</maven\\.compiler\\.release>`),
    );
    assert.equal(
      capture(
        buildFile,
        /<artifactId>maven-compiler-plugin<\/artifactId>\s*<version>([^<]+)<\/version>/,
      ),
      javaRelease.build.mavenCompilerPlugin,
      'maven-compiler-plugin version',
    );
    assert.equal(
      capture(buildFile, /<springdoc\.version>([^<]+)<\/springdoc\.version>/),
      springBootRelease.springdocVersion,
      'springdoc version',
    );
  } else {
    assert.equal(
      capture(buildFile, /id\("org\.springframework\.boot"\) version "([^"]+)"/),
      springBootRelease.version,
      'Spring Boot Gradle plugin version',
    );
    assert.match(
      buildFile,
      new RegExp(`JavaLanguageVersion\\.of\\(${versions.java}\\)`),
      'Gradle Java toolchain',
    );
    assert.match(
      buildFile,
      new RegExp(`options\\.release\\.set\\(${versions.java}\\)`),
      'Gradle compiler release',
    );
    assert.equal(
      capture(buildFile, /springdoc-openapi-starter-webmvc-ui:([^")]+)/),
      springBootRelease.springdocVersion,
      'springdoc dependency version',
    );
  }

  if (springBootRelease.line === '3.5') {
    assert.match(
      buildFile,
      /<artifactId>spring-boot-starter-web<\/artifactId>|spring-boot-starter-web"/,
      'Spring Boot 3.5 should use the web starter',
    );
    assert.doesNotMatch(buildFile, /spring-boot-starter-webmvc/);
    assert.match(buildFile, /flyway-core/);
    assert.doesNotMatch(buildFile, /spring-boot-starter-flyway/);
  } else {
    assert.match(
      buildFile,
      /spring-boot-starter-webmvc/,
      'Spring Boot 4.x should use the webmvc starter',
    );
    assert.match(buildFile, /spring-boot-starter-flyway/);
    assert.doesNotMatch(buildFile, /<artifactId>flyway-core<\/artifactId>|flywaydb:flyway-core/);
  }

  const applicationYml = await readProjectFile(
    project,
    `${project.backendName}/src/main/resources/application.yml`,
  );
  if (javaRelease.features.virtualThreads) {
    assert.match(applicationYml, /threads:\s*\n\s*virtual:\s*\n\s*enabled: true/);
  } else {
    assert.doesNotMatch(applicationYml, /threads:\s*\n\s*virtual:/);
  }
  if (springBootRelease.line === '3.5') {
    assert.match(applicationYml, /health:[\s\S]*probes:\s*\n\s*enabled: true/);
  } else {
    assert.doesNotMatch(applicationYml, /probes:/);
  }

  const greeting = await readProjectFile(
    project,
    `${project.backendName}/src/main/java/${packageDirectory}/domain/Greeting.java`,
  );
  if (javaRelease.features.patternMatchingForSwitch) {
    assert.match(greeting, /public sealed interface Greeting/);
  } else {
    assert.match(greeting, /public record Greeting\(String message\)/);
  }
  if (javaRelease.features.moduleImportDeclarations) {
    assert.match(greeting, /^import module java\.base;$/m);
    assert.doesNotMatch(greeting, /^import java\.time\./m);
  } else if (javaRelease.features.patternMatchingForSwitch) {
    assert.doesNotMatch(greeting, /^import module /m);
    assert.match(greeting, /^import java\.time\./m);
  } else {
    assert.doesNotMatch(greeting, /^import module /m);
    assert.doesNotMatch(greeting, /^import java\./m);
  }

  const packageJson = JSON.parse(
    await readProjectFile(project, `${project.frontendName}/package.json`),
  );
  assert.equal(packageJson.engines?.node, angularRelease.node, 'Angular Node engine range');
  assert.equal(
    packageJson.devDependencies?.typescript,
    angularRelease.typescript,
    'Angular TypeScript range',
  );
  for (const section of ['dependencies', 'devDependencies']) {
    for (const [name, range] of Object.entries(packageJson[section] ?? {})) {
      if (name.startsWith('@angular/')) {
        assert.equal(range, angularRelease.version, `${name} version`);
      }
    }
  }
  if (angularRelease.testRunner === 'karma') {
    assert.ok(packageJson.devDependencies?.karma, 'Angular 20 should include Karma');
    assert.equal(packageJson.devDependencies?.vitest, undefined);
  } else {
    assert.equal(packageJson.devDependencies?.vitest, angularRelease.testTooling.vitest);
    assert.equal(packageJson.devDependencies?.jsdom, angularRelease.testTooling.jsdom);
    assert.equal(packageJson.devDependencies?.karma, undefined);
  }

  const angularJson = JSON.parse(
    await readProjectFile(project, `${project.frontendName}/angular.json`),
  );
  assert.equal(
    angularJson.projects?.[project.frontendName]?.architect?.test?.builder,
    angularRelease.testRunner === 'karma' ? '@angular/build:karma' : '@angular/build:unit-test',
    'Angular test builder',
  );

  const tsconfigSpec = JSON.parse(
    await readProjectFile(project, `${project.frontendName}/tsconfig.spec.json`),
  );
  const expectedTypes = angularRelease.testRunner === 'karma' ? 'jasmine' : 'vitest/globals';
  assert.ok(
    Array.isArray(tsconfigSpec.compilerOptions?.types) &&
      tsconfigSpec.compilerOptions.types.includes(expectedTypes),
    `tsconfig.spec.json should include ${expectedTypes}`,
  );

  const appConfig = await readProjectFile(project, `${project.frontendName}/src/app/app.config.ts`);
  if (angularRelease.zoneless === 'provider') {
    assert.match(appConfig, /provideZonelessChangeDetection\(\)/);
  } else {
    assert.doesNotMatch(appConfig, /provideZonelessChangeDetection/);
  }

  if (options.docker) {
    const dockerfile = await readProjectFile(project, `${project.backendName}/Dockerfile`);
    assert.match(
      dockerfile,
      new RegExp(`FROM eclipse-temurin:${versions.java}-jre-alpine`),
      'Java runtime Docker image',
    );
    if (options.buildTool === 'maven') {
      assert.match(
        dockerfile,
        new RegExp(`FROM maven:3\\.9-eclipse-temurin-${versions.java}-alpine`),
        'Maven builder Docker image',
      );
    } else {
      assert.match(
        dockerfile,
        new RegExp(
          `FROM gradle:${escapeRegExp(javaRelease.build.gradle)}-jdk${versions.java}-alpine`,
        ),
        'Gradle builder Docker image',
      );
    }
  } else {
    await assertMissing(
      path.join(project.projectRoot, `${project.backendName}/Dockerfile`),
      'Dockerfile should be omitted when Docker is disabled',
    );
  }

  return {
    metadata,
    packageJson,
    angularJson,
    toolchain,
  };
}

/** Lists every generated file as a sorted, forward-slash project-relative path. */
export async function listProjectFiles(projectRoot) {
  const files = [];
  async function walk(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(entryPath);
      } else if (entry.isFile()) {
        files.push(path.relative(projectRoot, entryPath).split(path.sep).join('/'));
      }
    }
  }
  await walk(projectRoot);
  return files.sort();
}

/** Captures selected files plus the complete project tree for golden testing. */
export async function captureProjectSnapshot(project, relativePaths) {
  const files = {};
  for (const relativePath of relativePaths) {
    const normalized = relativePath.split(path.sep).join('/');
    files[normalized] = await readProjectFile(project, normalized);
  }
  return {
    files,
    tree: await listProjectFiles(project.projectRoot),
  };
}

/**
 * Compares a project snapshot with checked-in golden files. Set
 * UPDATE_VERSION_SNAPSHOTS=1 to refresh captured files after a deliberate
 * template change.
 */
export async function assertProjectSnapshot(caseName, snapshot) {
  const caseRoot = path.join(GOLDEN_ROOT, caseName);
  const update = process.env.UPDATE_VERSION_SNAPSHOTS === '1';

  if (update) {
    await rm(caseRoot, { recursive: true, force: true });
    for (const [relativePath, contents] of Object.entries(snapshot.files)) {
      const target = path.join(caseRoot, 'files', relativePath);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, contents);
    }
    await mkdir(caseRoot, { recursive: true });
    await writeFile(path.join(caseRoot, 'project-files.txt'), `${snapshot.tree.join('\n')}\n`);
    return;
  }

  for (const [relativePath, actual] of Object.entries(snapshot.files)) {
    const expectedPath = path.join(caseRoot, 'files', relativePath);
    let expected;
    try {
      expected = await readFile(expectedPath, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') {
        assert.fail(
          `Missing golden file ${path.relative(REPOSITORY_ROOT, expectedPath)}. ` +
            UPDATE_SNAPSHOTS_HINT,
        );
      }
      throw error;
    }
    assert.equal(
      actual,
      expected,
      `Golden file drift for ${caseName}/${relativePath}. Review the change and update snapshots deliberately.`,
    );
  }

  const expectedTreePath = path.join(caseRoot, 'project-files.txt');
  let expectedTree;
  try {
    expectedTree = await readFile(expectedTreePath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') {
      assert.fail(
        `Missing golden file ${path.relative(REPOSITORY_ROOT, expectedTreePath)}. ` +
          UPDATE_SNAPSHOTS_HINT,
      );
    }
    throw error;
  }
  assert.deepEqual(
    snapshot.tree,
    expectedTree.split(/\r?\n/).filter(Boolean),
    `Project file tree drift for ${caseName}.`,
  );

  // Catch stale fixture files left behind after a snapshot's captured file
  // list was narrowed. The generated tree check above only covers output.
  const fixtureFiles = await listProjectFiles(path.join(caseRoot, 'files'));
  assert.deepEqual(
    fixtureFiles,
    Object.keys(snapshot.files).sort(),
    `Golden fixture files for ${caseName} do not match the captured file list. ` +
      UPDATE_SNAPSHOTS_HINT,
  );
}

async function readProjectFile(project, relativePath) {
  return readFile(path.join(project.projectRoot, relativePath), 'utf8');
}

async function assertFile(filePath) {
  try {
    await access(filePath);
  } catch (error) {
    assert.fail(`Expected generated file ${filePath}.`);
    throw error;
  }
}

async function assertMissing(filePath, message) {
  try {
    await access(filePath);
  } catch {
    return;
  }
  assert.fail(message);
}

function capture(contents, pattern) {
  const match = pattern.exec(contents);
  assert.ok(match, `Expected ${pattern} in generated build file.`);
  return match[1];
}

function pascalCase(value) {
  return value
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join('');
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
