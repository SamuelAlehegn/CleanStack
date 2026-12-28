import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parse as parseYaml } from 'yaml';
import { createProgram } from '../dist/cli/program.js';
import { runNewCommand } from '../dist/cli/new.js';
import {
  UPGRADE_USAGE,
  collectUpgradeWarnings,
  parseUpgradeCommandArguments,
  runUpgradeCommand,
} from '../dist/cli/upgrade.js';

const silentLogger = { debug() {}, info() {}, success() {}, warn() {} };

function recordingLogger() {
  const messages = [];
  const record = (level) => (message) => messages.push(`${level}: ${message}`);
  return {
    messages,
    debug: record('debug'),
    info: record('info'),
    success: record('success'),
    warn: record('warn'),
  };
}

async function generateLegacyProject() {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'cleanstack-upgrade-'));
  await runNewCommand(
    [
      'demo',
      '--java',
      '17',
      '--spring-boot',
      '3.5',
      '--angular',
      '20',
      '--db',
      'h2',
      '--auth',
      'none',
      '--yes',
      '--no-entities',
    ],
    { cwd, logger: silentLogger },
  );
  return { root: cwd, projectRoot: path.join(cwd, 'demo') };
}

async function readProjectFile(projectRoot, relativePath) {
  return readFile(path.join(projectRoot, relativePath), 'utf8');
}

test('parses upgrade flags, aliases, and help', () => {
  assert.deepEqual(
    parseUpgradeCommandArguments([
      '--java',
      '25',
      '--spring-boot=4.1',
      '--angular',
      'latest',
      '--dry-run',
    ]),
    {
      java: '25',
      springBoot: '4.1',
      angular: 'latest',
      dryRun: true,
      help: false,
    },
  );
  assert.equal(parseUpgradeCommandArguments(['--springBoot', '4.0']).springBoot, '4.0');
  const help = parseUpgradeCommandArguments(['--help']);
  assert.equal(help.help, true);
  assert.match(UPGRADE_USAGE, /--java/);
  assert.match(UPGRADE_USAGE, /--spring-boot/);
  assert.match(UPGRADE_USAGE, /--angular/);
});

test('rejects invalid upgrade arguments', () => {
  assert.throws(() => parseUpgradeCommandArguments(['deploy']), /positional arguments/);
  assert.throws(() => parseUpgradeCommandArguments(['--java']), /requires a version value/);
  assert.throws(
    () => parseUpgradeCommandArguments(['--java', '21', '--java', '25']),
    /more than once/,
  );
  assert.throws(() => parseUpgradeCommandArguments(['--bogus']), /Unknown option/);
  assert.throws(
    () => parseUpgradeCommandArguments(['--dry-run=maybe']),
    /expects "true" or "false"/,
  );
});

test('routes upgrade through the CLI program', async () => {
  const calls = [];
  const program = createProgram({
    version: '9.9.9',
    logger: silentLogger,
    handlers: {
      upgradeCommand: async (args) => calls.push(args),
    },
    exitOverride: true,
  });
  await program.parseAsync(['upgrade', '--java', '25'], { from: 'user' });
  assert.deepEqual(calls, [['--java', '25']]);
});

test('upgrade updates metadata, configuration, and generated files while preserving protected regions', async () => {
  const { root, projectRoot } = await generateLegacyProject();
  try {
    const servicePath = 'demo-backend/src/main/java/com/example/service/GreetingService.java';
    const originalService = await readProjectFile(projectRoot, servicePath);
    await writeFile(
      path.join(projectRoot, servicePath),
      originalService.replace(
        /(\r?\n)(\s*)\/\/ <\/cleanstack:user-code>/,
        '$1    public String customGreeting() { return "kept"; }$1$2// </cleanstack:user-code>',
      ),
    );

    // A project-local configuration file should stay in sync with metadata.
    await writeFile(
      path.join(projectRoot, 'cleanstack.config.json'),
      `${JSON.stringify(
        { name: 'demo', versions: { java: 17, springBoot: '3.5', angular: 20 } },
        null,
        2,
      )}\n`,
    );

    const logger = recordingLogger();
    await runUpgradeCommand(['--java', '21', '--spring-boot', '4.1', '--angular', '22'], {
      cwd: projectRoot,
      logger,
    });

    const metadata = JSON.parse(await readProjectFile(projectRoot, '.cleanstack/project.json'));
    assert.deepEqual(metadata.config.versions, { java: 21, springBoot: '4.1', angular: 22 });

    const localConfig = JSON.parse(await readProjectFile(projectRoot, 'cleanstack.config.json'));
    assert.deepEqual(localConfig.versions, { java: 21, springBoot: '4.1', angular: 22 });

    assert.match(await readProjectFile(projectRoot, servicePath), /customGreeting/);

    const pom = await readProjectFile(projectRoot, 'demo-backend/pom.xml');
    assert.match(pom, /<version>4\.1\.2<\/version>/);
    assert.match(pom, /<java\.version>21<\/java\.version>/);
    assert.match(pom, /spring-boot-starter-webmvc/);

    const packageJson = JSON.parse(await readProjectFile(projectRoot, 'demo-ui/package.json'));
    assert.equal(packageJson.dependencies['@angular/core'], '^22.2.0');
    assert.match(packageJson.devDependencies.vitest, /^\^5\.0\.0$/);

    const output = logger.messages.join('\n');
    assert.match(output, /Upgrade summary/);
    assert.match(output, /Java:\s+17 -> 21/);
    assert.match(output, /Spring Boot:\s+3\.5 -> 4\.1/);
    assert.match(output, /Angular:\s+20 -> 22/);
    assert.match(output, /Potential breaking changes/);
    assert.match(output, /Vitest/);
    assert.match(output, /Upgraded project toolchain/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('upgrade --dry-run reports changes without writing project files', async () => {
  const { root, projectRoot } = await generateLegacyProject();
  try {
    const pomBefore = await readProjectFile(projectRoot, 'demo-backend/pom.xml');
    const metadataBefore = await readProjectFile(projectRoot, '.cleanstack/project.json');

    const logger = recordingLogger();
    await runUpgradeCommand(['--java', '21', '--dry-run'], { cwd: projectRoot, logger });

    assert.equal(await readProjectFile(projectRoot, 'demo-backend/pom.xml'), pomBefore);
    assert.equal(await readProjectFile(projectRoot, '.cleanstack/project.json'), metadataBefore);
    const output = logger.messages.join('\n');
    assert.match(output, /Java:\s+17 -> 21/);
    assert.match(output, /Dry run/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('upgrade rejects incompatible toolchains before touching files', async () => {
  const { root, projectRoot } = await generateLegacyProject();
  try {
    const metadataBefore = await readProjectFile(projectRoot, '.cleanstack/project.json');
    await assert.rejects(
      runUpgradeCommand(['--java', '25'], { cwd: projectRoot, logger: recordingLogger() }),
      /does not support Java 25/,
    );
    assert.equal(await readProjectFile(projectRoot, '.cleanstack/project.json'), metadataBefore);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('upgrade with no flags leaves the project untouched', async () => {
  const { root, projectRoot } = await generateLegacyProject();
  try {
    const metadataBefore = await readProjectFile(projectRoot, '.cleanstack/project.json');
    const logger = recordingLogger();
    await runUpgradeCommand([], { cwd: projectRoot, logger });
    assert.equal(await readProjectFile(projectRoot, '.cleanstack/project.json'), metadataBefore);
    assert.match(logger.messages.join('\n'), /No version changes requested/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('upgrade preserves an edited file without protected regions', async () => {
  const { root, projectRoot } = await generateLegacyProject();
  try {
    const packagePath = 'demo-ui/package.json';
    const customized = (await readProjectFile(projectRoot, packagePath)).replace(
      '"private": true,',
      '"private": true,\n  "custom": true,',
    );
    await writeFile(path.join(projectRoot, packagePath), customized);

    const logger = recordingLogger();
    await runUpgradeCommand(['--angular', '21'], { cwd: projectRoot, logger });
    assert.equal(await readProjectFile(projectRoot, packagePath), customized);
    assert.match(logger.messages.join('\n'), /preserved package\.json/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('upgrade updates YAML project configuration and supports keywords', async () => {
  const { root, projectRoot } = await generateLegacyProject();
  try {
    const yamlPath = path.join(projectRoot, 'cleanstack.config.yml');
    await writeFile(
      yamlPath,
      'name: demo\nversions:\n  java: 17\n  springBoot: "3.5"\n  angular: 20\n',
    );
    await runUpgradeCommand(['--java', 'lts'], { cwd: projectRoot, logger: recordingLogger() });
    const parsed = parseYaml(await readFile(yamlPath, 'utf8'));
    assert.equal(parsed.versions.java, 21);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('collectUpgradeWarnings explains breaking changes by dimension', () => {
  const warnings = collectUpgradeWarnings(
    { java: 17, springBoot: '3.5', angular: 20 },
    { java: 25, springBoot: '4.1', angular: 22 },
  );
  const output = warnings.join('\n');
  assert.match(output, /Java 25/);
  assert.match(output, /Spring Boot 4 starters/);
  assert.match(output, /Vitest/);
  assert.match(output, /Node\.js/);
});
