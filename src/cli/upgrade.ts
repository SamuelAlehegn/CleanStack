import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isMap, parseDocument } from 'yaml';
import { CliOptionError, findConfigFile } from '../core/config-loader.js';
import type { ProjectConfig } from '../core/config.js';
import { resolveProjectConfig } from '../core/project-metadata.js';
import { locateGeneratedProject } from '../core/project.js';
import {
  ANGULAR_VERSIONS,
  JAVA_VERSIONS,
  SPRING_BOOT_LINES,
  assertSupportedVersions,
  buildToolchainContext,
  formatVersions,
  getAngularRelease,
  resolveAngularVersion,
  resolveJavaVersion,
  resolveSpringBootLine,
  type AngularVersion,
  type JavaVersion,
  type Requested,
  type SpringBootLine,
  type VersionConfig,
} from '../core/versions.js';
import { stripBom } from '../utils/text.js';
import type { Logger } from '../utils/logger.js';
import { loadCommandExtensions } from './extensions.js';
import { runRegenerateCommand } from './regenerate.js';

export interface UpgradeCommandOptions {
  cwd?: string;
  logger: Logger;
}

export interface UpgradeCommandArguments {
  java?: string;
  springBoot?: string;
  angular?: string;
  dryRun: boolean;
  help: boolean;
}

export const UPGRADE_USAGE = `Usage: cleanstack upgrade [options]

Upgrade a generated project's Java, Spring Boot, and Angular versions.
The current versions are read from the project configuration, changed
versions are shown before any files are touched, and generated files are
re-rendered while preserving protected regions.

Options:
  --java <${JAVA_VERSIONS.join('|')}|latest|lts>
                               Target Java version
  --spring-boot <${SPRING_BOOT_LINES.join('|')}|latest|lts>
                               Target Spring Boot line
  --angular <${ANGULAR_VERSIONS.join('|')}|latest|lts>
                               Target Angular version
  --dry-run                    Show what would change without writing files
  -h, --help                   Show this help`;

/** Parses `cleanstack upgrade` flags into a small, testable shape. */
export function parseUpgradeCommandArguments(args: string[]): UpgradeCommandArguments {
  const result: UpgradeCommandArguments = {
    dryRun: false,
    help: false,
  };

  const assignValue = (
    flag: string,
    current: string | undefined,
    value: string | undefined,
  ): string => {
    if (value === undefined || value.trim() === '') {
      throw new CliOptionError(`Option "${flag}" requires a version value.`);
    }
    if (current !== undefined) {
      throw new CliOptionError(`Option "${flag}" was provided more than once.`);
    }
    return value.trim();
  };

  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]!;
    if (token === '--') {
      const remaining = args.slice(index + 1);
      if (remaining.length > 0) {
        throw new CliOptionError(
          `"cleanstack upgrade" does not accept positional arguments (received "${remaining[0]}").`,
        );
      }
      break;
    }
    if (!token.startsWith('-')) {
      throw new CliOptionError(
        `"cleanstack upgrade" does not accept positional arguments (received "${token}").`,
      );
    }

    const [flag, inlineValue] = splitOption(token);
    switch (flag) {
      case '--help':
      case '-h':
        rejectValue(flag, inlineValue);
        result.help = true;
        break;
      case '--verbose':
      case '-v':
      case '--quiet':
      case '-q':
        rejectValue(flag, inlineValue);
        break;
      case '--dry-run':
        result.dryRun = parseBooleanFlag(flag, inlineValue, true);
        break;
      case '--java':
        result.java = assignValue(flag, result.java, takeValue(args, index, inlineValue));
        if (inlineValue === undefined) index += 1;
        break;
      case '--spring-boot':
      case '--springBoot':
        result.springBoot = assignValue(
          flag,
          result.springBoot,
          takeValue(args, index, inlineValue),
        );
        if (inlineValue === undefined) index += 1;
        break;
      case '--angular':
        result.angular = assignValue(flag, result.angular, takeValue(args, index, inlineValue));
        if (inlineValue === undefined) index += 1;
        break;
      default:
        throw new CliOptionError(`Unknown option "${flag}" for the upgrade command.`, [
          'Run "cleanstack upgrade --help" to see supported options.',
        ]);
    }
  }

  return result;
}

export async function runUpgradeCommand(
  args: string[],
  options: UpgradeCommandOptions,
): Promise<void> {
  const parsed = parseUpgradeCommandArguments(args);
  if (parsed.help) {
    options.logger.info(UPGRADE_USAGE);
    return;
  }

  const cwd = path.resolve(options.cwd ?? process.cwd());
  const project = await locateGeneratedProject({ cwd });
  await loadCommandExtensions({ cwd, projectRoot: project.rootDir, logger: options.logger });

  const currentConfig = await resolveProjectConfig(project, { cwd });
  const currentVersions = currentConfig.versions;
  const targetVersions: VersionConfig = {
    java:
      parsed.java === undefined
        ? currentVersions.java
        : resolveJavaVersion(toJavaRequest(parsed.java)),
    springBoot:
      parsed.springBoot === undefined
        ? currentVersions.springBoot
        : resolveSpringBootLine(toSpringBootRequest(parsed.springBoot)),
    angular:
      parsed.angular === undefined
        ? currentVersions.angular
        : resolveAngularVersion(toAngularRequest(parsed.angular)),
  };
  assertSupportedVersions(targetVersions);

  logUpgradeSummary(options.logger, currentVersions, targetVersions);

  const changed = hasVersionChanges(currentVersions, targetVersions);
  if (!changed) {
    options.logger.info('No version changes requested.');
    options.logger.info(
      'Pass --java, --spring-boot, or --angular to choose a target version for this project.',
    );
    return;
  }

  const warnings = collectUpgradeWarnings(currentVersions, targetVersions);
  if (warnings.length > 0) {
    options.logger.warn('Potential breaking changes:');
    for (const warning of warnings) {
      options.logger.warn(`  - ${warning}`);
    }
  }

  const targetConfig: ProjectConfig = { ...currentConfig, versions: targetVersions };
  const regenerateArgs = parsed.dryRun ? ['--all', '--dry-run'] : ['--all'];
  await runRegenerateCommand(regenerateArgs, {
    cwd,
    logger: options.logger,
    configOverride: targetConfig,
    previousConfig: currentConfig,
  });

  if (parsed.dryRun) {
    options.logger.info('Dry run: no project configuration or generated files were changed.');
    return;
  }

  try {
    await updateProjectConfigFile(project.rootDir, targetVersions, options.logger);
  } catch (error) {
    options.logger.warn(
      `Project metadata was updated, but a nearby configuration file could not be updated: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  options.logger.success(`Upgraded project toolchain to ${formatVersions(targetVersions)}.`);
  options.logger.info(
    'Review the changed files, reinstall dependencies, and run your project tests. Existing database migrations were preserved.',
  );
}

/**
 * Produces actionable warnings for every changed dimension. The text mirrors
 * the migration notes in docs/VERSIONS.md without claiming to know the user's
 * application code.
 */
export function collectUpgradeWarnings(current: VersionConfig, target: VersionConfig): string[] {
  const warnings: string[] = [];

  if (target.java !== current.java) {
    if (target.java < current.java) {
      warnings.push(
        `Java ${current.java} -> ${target.java} is a downgrade. Remove uses of language features newer than Java ${target.java} and update CI/build images.`,
      );
    } else if (target.java === 25) {
      warnings.push(
        'Java 25 generated code uses module imports and newer build tooling (Maven compiler plugin 3.14.1 / Gradle 9.1.0). Install JDK 25, update JAVA_HOME and CI, then rebuild.',
      );
    } else {
      warnings.push(
        `Java ${current.java} -> ${target.java} may use newer Java language features. Install JDK ${target.java}, update JAVA_HOME and CI, then rebuild.`,
      );
    }
  }

  if (target.springBoot !== current.springBoot) {
    const currentLine = Number.parseFloat(current.springBoot);
    const targetLine = Number.parseFloat(target.springBoot);
    if (targetLine < currentLine) {
      warnings.push(
        `Spring Boot ${current.springBoot} -> ${target.springBoot} is a downgrade. Review API and dependency compatibility before building.`,
      );
    } else if (currentLine < 4 && targetLine >= 4) {
      warnings.push(
        `Spring Boot ${current.springBoot} -> ${target.springBoot} is a major upgrade: generated build files switch to Spring Boot 4 starters and springdoc 3.x, and Spring Framework 7 / Jakarta changes may require code updates. Review migration notes and the regenerated build files.`,
      );
    } else {
      warnings.push(
        `Spring Boot ${current.springBoot} -> ${target.springBoot} may change auto-configuration and managed dependency versions. Review the release notes and the regenerated build files.`,
      );
    }
  }

  if (target.angular !== current.angular) {
    if (target.angular < current.angular) {
      warnings.push(
        `Angular ${current.angular} -> ${target.angular} is a downgrade. Review removed APIs and reinstall frontend dependencies.`,
      );
    } else {
      if (current.angular < 21 && target.angular >= 21) {
        warnings.push(
          `Angular ${current.angular} -> ${target.angular} changes the test runner from Karma/Jasmine to Vitest/jsdom and enables zoneless change detection by default. Update component tests and remove any manual zoneless provider that is no longer needed.`,
        );
      }
      if (target.angular >= 22) {
        const release = getAngularRelease(target.angular);
        warnings.push(
          `Angular ${target.angular} requires Node.js ${release.node} and TypeScript ${release.typescript}. Update Node.js and reinstall frontend dependencies.`,
        );
      }
    }
  }

  return warnings;
}

function hasVersionChanges(current: VersionConfig, target: VersionConfig): boolean {
  return (
    current.java !== target.java ||
    current.springBoot !== target.springBoot ||
    current.angular !== target.angular
  );
}

function logUpgradeSummary(logger: Logger, current: VersionConfig, target: VersionConfig): void {
  logger.info('Upgrade summary');
  logger.info(`  Java:        ${formatChange(current.java, target.java)}`);
  logger.info(`  Spring Boot: ${formatChange(current.springBoot, target.springBoot)}`);
  logger.info(`  Angular:     ${formatChange(current.angular, target.angular)}`);
}

function formatChange<T extends string | number>(current: T, target: T): string {
  return current === target ? `${current} (unchanged)` : `${current} -> ${target}`;
}

function toJavaRequest(value: string): Requested<JavaVersion> {
  if (value === 'latest' || value === 'lts') return value;
  const numeric = Number(value);
  return (Number.isFinite(numeric) ? numeric : value) as Requested<JavaVersion>;
}

function toSpringBootRequest(value: string): Requested<SpringBootLine> {
  if (value === 'latest' || value === 'lts') return value;
  return value as Requested<SpringBootLine>;
}

function toAngularRequest(value: string): Requested<AngularVersion> {
  if (value === 'latest' || value === 'lts') return value;
  const numeric = Number(value);
  return (Number.isFinite(numeric) ? numeric : value) as Requested<AngularVersion>;
}

async function updateProjectConfigFile(
  projectRoot: string,
  versions: VersionConfig,
  logger: Logger,
): Promise<void> {
  const configPath = await findConfigFile(projectRoot);
  if (configPath === undefined) return;

  const relativePath = path.relative(projectRoot, configPath);
  const extension = path.extname(configPath).toLowerCase();
  const baseName = path.basename(configPath);

  if (extension === '.json' || baseName === '.cleanstackrc' || baseName === '.cleanstackrc.json') {
    const contents = stripBom(await readFile(configPath, 'utf8'));
    const parsed: unknown = JSON.parse(contents);
    if (!isRecord(parsed)) {
      logger.warn(`Could not update ${relativePath}: the configuration must be a JSON object.`);
      return;
    }
    const updated = { ...parsed, versions: { ...versions } };
    const next = `${JSON.stringify(updated, null, 2)}\n`;
    if (next !== contents) await writeFile(configPath, next, 'utf8');
    logger.info(`Updated version configuration in ${relativePath}.`);
    return;
  }

  if (
    extension === '.yml' ||
    extension === '.yaml' ||
    baseName === '.cleanstackrc.yml' ||
    baseName === '.cleanstackrc.yaml'
  ) {
    const contents = stripBom(await readFile(configPath, 'utf8'));
    const document = parseDocument(contents);
    if (document.errors.length > 0 || !isMap(document.contents)) {
      logger.warn(
        `Could not update ${relativePath}: the configuration is not a valid YAML mapping.`,
      );
      return;
    }
    const parsed = document.toJS() as unknown;
    if (!isRecord(parsed) || (parsed.versions !== undefined && !isRecord(parsed.versions))) {
      logger.warn(`Could not update ${relativePath}: the "versions" setting must be a mapping.`);
      return;
    }
    document.setIn(['versions', 'java'], versions.java);
    document.setIn(['versions', 'springBoot'], versions.springBoot);
    document.setIn(['versions', 'angular'], versions.angular);
    const nextText = String(document);
    const next = nextText.endsWith('\n') ? nextText : `${nextText}\n`;
    if (next !== contents) await writeFile(configPath, next, 'utf8');
    logger.info(`Updated version configuration in ${relativePath}.`);
    return;
  }

  const toolchain = buildToolchainContext(versions);
  logger.warn(
    `Could not automatically update ${relativePath}. Set versions.java=${versions.java}, versions.springBoot=${versions.springBoot}, and versions.angular=${versions.angular} (for example Java ${toolchain.java.version}, Spring Boot ${versions.springBoot}) to keep it in sync.`,
  );
}

function takeValue(
  args: string[],
  index: number,
  inlineValue: string | undefined,
): string | undefined {
  if (inlineValue !== undefined) return inlineValue;
  const next = args[index + 1];
  if (next === undefined || next.startsWith('-')) return undefined;
  return next;
}

function splitOption(token: string): [string, string | undefined] {
  const separator = token.indexOf('=');
  if (separator === -1) return [token, undefined];
  return [token.slice(0, separator), token.slice(separator + 1)];
}

function parseBooleanFlag(flag: string, value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new CliOptionError(`Option "${flag}" expects "true" or "false", received "${value}".`);
}

function rejectValue(flag: string, value: string | undefined): void {
  if (value !== undefined) {
    throw new CliOptionError(`Option "${flag}" does not accept a value.`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
