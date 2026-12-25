import { readFile, stat, statfs } from 'node:fs/promises';
import path from 'node:path';
import { ZodError } from 'zod';
import { CliOptionError, ConfigLoader, resolveConfigFile } from '../core/config-loader.js';
import { formatZodError } from '../core/entity-parser.js';
import { locateGeneratedProject, type GeneratedProject } from '../core/project.js';
import { readProjectMetadata } from '../core/project-metadata.js';
import { DEFAULT_VERSION_CONFIG, getAngularRelease } from '../core/versions.js';
import type { TemplateManifest } from '../templates/manifest.js';
import { BUILT_IN_TEMPLATE_ROOT } from '../templates/template-engine.js';
import { execCommand } from '../utils/command.js';
import type { Logger } from '../utils/logger.js';
import { isPathInside } from '../utils/path-safety.js';
import { stripBom } from '../utils/text.js';

const COMMAND_TIMEOUT_MS = 5000;
const MIN_NODE_MAJOR = 22;
/** Default Angular release's Node range; the template reads the same matrix entry. */
export const GENERATED_ANGULAR_NODE_RANGE = getAngularRelease(DEFAULT_VERSION_CONFIG.angular).node;
const MIN_JAVA_MAJOR = 17;
const TEMPLATE_PACKS = ['spring-boot', 'angular', 'project'] as const;
/** Limits how many template problems are printed before the rest are summarized. */
const MAX_TEMPLATE_PROBLEMS = 5;
/** Below this the generated project may not fit on disk. */
const FAIL_FREE_DISK_BYTES = 200 * 1024 * 1024;
/** Below this a large build can run out of room. */
const WARN_FREE_DISK_BYTES = 1024 * 1024 * 1024;

export const DOCTOR_USAGE = `Usage: cleanstack doctor

Check the environment for problems that prevent generated projects from
building or running.

Checks:
  Node.js, Java, Maven or Gradle, Angular CLI (optional), Git, disk space,
  configuration, and built-in templates

Options:
  -h, --help Show this help`;

export type DoctorCheckStatus = 'ok' | 'warn' | 'fail' | 'info';

export interface DoctorCheck {
  name: string;
  status: DoctorCheckStatus;
  detail: string;
  suggestions?: string[];
}

export interface DoctorReport {
  checks: DoctorCheck[];
  passed: number;
  warnings: number;
  failures: number;
}

export interface CommandResult {
  stdout: string;
  stderr: string;
}

/** Runs an external command. Injected in tests so the doctor never depends on the host. */
export type CommandRunner = (command: string, args: string[]) => Promise<CommandResult>;

export interface DoctorCheckOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  commandRunner?: CommandRunner;
  nodeVersion?: string;
  templateRoot?: string;
  /** Overrides the detected free space, in bytes. Used by tests. */
  freeDiskBytes?: number;
}

export interface DoctorCommandOptions extends DoctorCheckOptions {
  logger: Logger;
  /** Overridden in tests; defaults to setting process.exitCode. */
  setExitCode?: (code: number) => void;
}

const defaultRunner: CommandRunner = async (command, args) =>
  execCommand(command, args, {
    timeout: COMMAND_TIMEOUT_MS,
    windowsHide: true,
    maxBuffer: 1024 * 1024,
  });

export async function runDoctorCommand(
  args: string[],
  options: DoctorCommandOptions,
): Promise<void> {
  const parsed = parseDoctorArguments(args);
  if (parsed.help) {
    options.logger.info(DOCTOR_USAGE);
    return;
  }

  const report = await collectDoctorReport(options);
  printReport(options.logger, report);

  if (report.failures > 0) {
    const setExitCode =
      options.setExitCode ??
      ((code: number) => {
        process.exitCode = code;
      });
    setExitCode(1);
  }
}

/** Collects every environment check without writing output. */
export async function collectDoctorReport(options: DoctorCheckOptions = {}): Promise<DoctorReport> {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const env = options.env ?? process.env;
  const runner = options.commandRunner ?? defaultRunner;
  const project = await detectProject(cwd);
  const angularNodeRange = await projectAngularNodeRange(project);
  const targetJava = await projectJavaVersion(project);

  const checks = await Promise.all([
    checkNode(
      options.nodeVersion ?? process.versions.node,
      project?.frontend !== undefined,
      angularNodeRange,
    ),
    checkJava(runner, targetJava),
    checkBuildTool(project, runner),
    checkAngularCli(project, runner),
    checkGit(runner),
    checkDiskSpace(cwd, options.freeDiskBytes),
    checkConfiguration(cwd, env),
    checkTemplates(options.templateRoot ?? BUILT_IN_TEMPLATE_ROOT),
  ]);

  return {
    checks,
    passed: checks.filter((check) => check.status === 'ok').length,
    warnings: checks.filter((check) => check.status === 'warn').length,
    failures: checks.filter((check) => check.status === 'fail').length,
  };
}

/**
 * Accepts only help flags. Doctor takes no inputs, so unknown options get a
 * targeted hint instead of being silently ignored.
 */
export function parseDoctorArguments(args: string[]): { help: boolean } {
  let help = false;
  for (const token of args) {
    if (token === '--help' || token === '-h') {
      help = true;
      continue;
    }
    if (token === '--verbose' || token === '-v' || token === '--quiet' || token === '-q') {
      continue;
    }
    if (token.startsWith('-')) {
      throw new CliOptionError(`Unknown option "${token}" for "cleanstack doctor".`, [
        'Run "cleanstack doctor --help" to see what this command checks.',
      ]);
    }
    throw new CliOptionError(
      `"cleanstack doctor" does not accept arguments (received "${token}").`,
      ['Run "cleanstack doctor" without arguments.'],
    );
  }
  return { help };
}

/** Uses the Angular major stored for the project, falling back to the baseline. */
async function projectAngularNodeRange(project: GeneratedProject | undefined): Promise<string> {
  if (project === undefined) return GENERATED_ANGULAR_NODE_RANGE;
  try {
    const metadata = await readProjectMetadata(project.rootDir);
    const versions = metadata?.versions ?? DEFAULT_VERSION_CONFIG;
    return getAngularRelease(versions.angular).node;
  } catch {
    // Broken metadata is reported by the configuration check; keep Node usable.
    return GENERATED_ANGULAR_NODE_RANGE;
  }
}

function checkNode(
  version: string,
  hasFrontend = false,
  angularNodeRange = GENERATED_ANGULAR_NODE_RANGE,
): DoctorCheck {
  const parsed = parseNodeVersion(version);
  if (parsed === undefined) {
    return {
      name: 'Node.js',
      status: 'warn',
      detail: `Node.js version "${version}" could not be parsed.`,
      suggestions: ['Run "node --version" and check that Node.js is on PATH.'],
    };
  }

  if (parsed.major < MIN_NODE_MAJOR) {
    return {
      name: 'Node.js',
      status: 'fail',
      detail: `Node.js ${version} is too old; CleanStack requires ${MIN_NODE_MAJOR}+.`,
      suggestions: [
        `Install Node.js ${MIN_NODE_MAJOR} or newer from https://nodejs.org.`,
        'With nvm: "nvm install 22 && nvm use 22".',
      ],
    };
  }

  if (hasFrontend && !satisfiesNodeRange(parsed, angularNodeRange)) {
    return {
      name: 'Node.js',
      status: 'warn',
      detail: `Node.js ${version} does not satisfy the generated Angular engine range (${angularNodeRange}).`,
      suggestions: [
        `Use a supported Node.js release: ${angularNodeRange}.`,
        'With nvm: "nvm install 22 && nvm use 22" (or the latest supported LTS line).',
        'Check the "engines" field in the generated frontend package.json for the exact range.',
      ],
    };
  }

  return { name: 'Node.js', status: 'ok', detail: `Node.js ${version}` };
}

interface ParsedNodeVersion {
  major: number;
  minor: number;
  patch: number;
}

function parseNodeVersion(version: string): ParsedNodeVersion | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version.trim());
  if (match === null) return undefined;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

/** Handles the caret/OR ranges used by the generated Angular package.json. */
function satisfiesNodeRange(version: ParsedNodeVersion, range: string): boolean {
  return range
    .split('||')
    .map((alternative) => alternative.trim())
    .some((alternative) => satisfiesCaretRange(version, alternative));
}

function satisfiesCaretRange(version: ParsedNodeVersion, range: string): boolean {
  const match = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(range);
  if (match === null) return false;

  const lower: ParsedNodeVersion = {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
  if (compareNodeVersions(version, lower) < 0) return false;

  const upper: ParsedNodeVersion =
    lower.major > 0
      ? { major: lower.major + 1, minor: 0, patch: 0 }
      : lower.minor > 0
        ? { major: 0, minor: lower.minor + 1, patch: 0 }
        : { major: 0, minor: 0, patch: lower.patch + 1 };
  return compareNodeVersions(version, upper) < 0;
}

function compareNodeVersions(a: ParsedNodeVersion, b: ParsedNodeVersion): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

async function projectJavaVersion(project: GeneratedProject | undefined): Promise<number> {
  if (project === undefined) return DEFAULT_VERSION_CONFIG.java;
  try {
    const metadata = await readProjectMetadata(project.rootDir);
    return (metadata?.versions ?? DEFAULT_VERSION_CONFIG).java;
  } catch {
    // Broken metadata is reported by the configuration check; keep Java usable.
    return DEFAULT_VERSION_CONFIG.java;
  }
}

async function checkJava(runner: CommandRunner, targetJava: number): Promise<DoctorCheck> {
  try {
    const result = await runner('java', ['-version']);
    const output = `${result.stderr}\n${result.stdout}`.trim();
    const major = parseJavaMajor(output);
    if (major === undefined) {
      return {
        name: 'Java',
        status: 'warn',
        detail: 'Java is installed, but its version could not be parsed.',
        suggestions: ['Run "java -version" manually and check that Java is on PATH.'],
      };
    }
    if (major >= targetJava) {
      return { name: 'Java', status: 'ok', detail: `Java ${major}` };
    }
    return {
      name: 'Java',
      status: major >= MIN_JAVA_MAJOR ? 'warn' : 'fail',
      detail: `Java ${major} found; the generated backend targets Java ${targetJava}.`,
      suggestions: [
        `Install JDK ${targetJava} or newer (for example Eclipse Temurin or Microsoft OpenJDK).`,
        'Set JAVA_HOME to the JDK installation and add its bin directory to PATH.',
        'Run "java -version" to verify the active JDK.',
      ],
    };
  } catch {
    return {
      name: 'Java',
      status: 'warn',
      detail: 'Java was not found on PATH.',
      suggestions: [
        `Install JDK ${targetJava} or newer to build the generated backend.`,
        'Set JAVA_HOME and add its bin directory to PATH, then open a new terminal.',
      ],
    };
  }
}

async function checkBuildTool(
  project: GeneratedProject | undefined,
  runner: CommandRunner,
): Promise<DoctorCheck> {
  const expected = project?.backend?.buildTool;
  const tools: Array<'maven' | 'gradle'> = expected ? [expected] : ['maven', 'gradle'];
  let wrapperFound = false;

  for (const tool of tools) {
    const wrapper = await projectBuildWrapper(project, tool);
    if (wrapper !== undefined) {
      wrapperFound = true;
      const probe = await probeBuildTool(tool, runner, wrapper);
      if (probe.available) {
        const version = probe.version === undefined ? '' : ` ${probe.version}`;
        return {
          name: 'Build tool',
          status: 'ok',
          detail: `${labelFor(tool)}${version} (project wrapper)`,
        };
      }
    }

    const probe = await probeBuildTool(tool, runner);
    if (probe.available) {
      const version = probe.version === undefined ? '' : ` ${probe.version}`;
      return { name: 'Build tool', status: 'ok', detail: `${labelFor(tool)}${version}` };
    }
  }

  if (expected !== undefined) {
    return {
      name: 'Build tool',
      status: 'warn',
      detail: `${labelFor(expected)} was not found, but this project uses ${expected}.`,
      suggestions: wrapperFound
        ? [
            `The project wrapper could not run; check that "${wrapperName(expected)}" is executable, or install ${labelFor(expected)}.`,
            `Alternatively regenerate with --build ${expected === 'maven' ? 'gradle' : 'maven'}.`,
          ]
        : [
            `Install ${labelFor(expected)} or regenerate the project so it includes "${wrapperName(expected)}".`,
            `Alternatively regenerate with --build ${expected === 'maven' ? 'gradle' : 'maven'}.`,
          ],
    };
  }

  return {
    name: 'Build tool',
    status: 'warn',
    detail: 'Neither Maven nor Gradle was found on PATH.',
    suggestions: [
      'Install Maven 3.9+ or Gradle 8+, depending on the project you generate.',
      'Pass --build maven or --build gradle to "cleanstack new" to choose explicitly.',
    ],
  };
}

/** Returns the project-local build wrapper when the generated project ships one. */
async function projectBuildWrapper(
  project: GeneratedProject | undefined,
  tool: 'maven' | 'gradle',
): Promise<string | undefined> {
  const backend = project?.backend;
  if (backend === undefined || backend.buildTool !== tool) return undefined;

  const names = tool === 'maven' ? ['mvnw', 'mvnw.cmd'] : ['gradlew', 'gradlew.bat'];
  const preferred =
    process.platform === 'win32'
      ? tool === 'maven'
        ? 'mvnw.cmd'
        : 'gradlew.bat'
      : tool === 'maven'
        ? 'mvnw'
        : 'gradlew';
  for (const name of [preferred, ...names]) {
    const wrapper = path.join(backend.directory, name);
    if (await fileExists(wrapper)) return wrapper;
  }
  return undefined;
}

function wrapperName(tool: 'maven' | 'gradle'): string {
  if (tool === 'maven') return process.platform === 'win32' ? '.\\mvnw.cmd' : './mvnw';
  return process.platform === 'win32' ? '.\\gradlew.bat' : './gradlew';
}

async function probeBuildTool(
  tool: 'maven' | 'gradle',
  runner: CommandRunner,
  executable?: string,
): Promise<{ available: boolean; version?: string }> {
  try {
    const result =
      tool === 'maven'
        ? await runner(executable ?? 'mvn', ['-version'])
        : await runner(executable ?? 'gradle', ['--version']);
    const output = `${result.stdout}\n${result.stderr}`;
    const version =
      tool === 'maven'
        ? /Apache Maven\s+([^\s]+)/.exec(output)?.[1]
        : /Gradle\s+([^\s]+)/.exec(output)?.[1];
    return version === undefined ? { available: true } : { available: true, version };
  } catch {
    return { available: false };
  }
}

/**
 * Angular CLI is optional: generated frontends install it as a devDependency.
 * The check only warns when a frontend exists and neither a global nor a local
 * CLI is available.
 */
async function checkAngularCli(
  project: GeneratedProject | undefined,
  runner: CommandRunner,
): Promise<DoctorCheck> {
  const frontend = project?.frontend;

  try {
    const result = await runner('ng', ['version']);
    const output = `${result.stdout}\n${result.stderr}`;
    const version = /Angular CLI:\s*([^\s]+)/.exec(output)?.[1];
    return {
      name: 'Angular CLI',
      status: 'ok',
      detail: version === undefined ? 'Angular CLI is installed.' : `Angular CLI ${version}`,
    };
  } catch {
    if (frontend === undefined) {
      return {
        name: 'Angular CLI',
        status: 'info',
        detail: 'Angular CLI was not found (optional; only needed for frontend projects).',
      };
    }

    if (await directoryExists(path.join(frontend.directory, 'node_modules', '@angular', 'cli'))) {
      return {
        name: 'Angular CLI',
        status: 'ok',
        detail: `Angular CLI is installed locally in ${displayDirectory(frontend)}.`,
      };
    }

    return {
      name: 'Angular CLI',
      status: 'warn',
      detail: `Angular CLI was not found, but ${displayDirectory(frontend)} uses it.`,
      suggestions: [
        `Change into the frontend directory: cd "${displayDirectory(frontend)}".`,
        'Then install the frontend dependencies: npm install.',
        'Use "npx ng" from the frontend directory, or install the CLI globally: npm install -g @angular/cli.',
      ],
    };
  }
}

async function checkGit(runner: CommandRunner): Promise<DoctorCheck> {
  try {
    const result = await runner('git', ['--version']);
    const output = `${result.stdout}\n${result.stderr}`.trim();
    const version = /git version\s+([^\s]+)/i.exec(output)?.[1];
    return {
      name: 'Git',
      status: 'ok',
      detail: version === undefined ? 'Git is installed' : `Git ${version}`,
    };
  } catch {
    return {
      name: 'Git',
      status: 'warn',
      detail: 'Git was not found on PATH.',
      suggestions: [
        'Install Git from https://git-scm.com.',
        'Generation still works; only "cleanstack new --git" needs Git.',
      ],
    };
  }
}

async function checkDiskSpace(
  cwd: string,
  freeDiskBytes: number | undefined,
): Promise<DoctorCheck> {
  let free = freeDiskBytes;
  if (free === undefined) {
    try {
      const stats = await statfs(cwd);
      free = Number(stats.bavail) * Number(stats.bsize);
    } catch {
      return {
        name: 'Disk space',
        status: 'warn',
        detail: `Could not determine free space for ${cwd}.`,
        suggestions: [
          'Check that the directory exists and is readable.',
          diskSpaceInspectionHint(),
        ],
      };
    }
  }

  if (!Number.isFinite(free) || free < 0) {
    return {
      name: 'Disk space',
      status: 'warn',
      detail: 'Free disk space could not be determined.',
      suggestions: [diskSpaceInspectionHint()],
    };
  }

  if (free < FAIL_FREE_DISK_BYTES) {
    return {
      name: 'Disk space',
      status: 'fail',
      detail: `${formatBytes(free)} free; at least ${formatBytes(FAIL_FREE_DISK_BYTES)} is needed.`,
      suggestions: [
        'Free disk space before generating or building the project.',
        'Remove caches and build output such as node_modules, target, and dist.',
        'Choose an output directory on a drive with more room.',
      ],
    };
  }

  if (free < WARN_FREE_DISK_BYTES) {
    return {
      name: 'Disk space',
      status: 'warn',
      detail: `${formatBytes(free)} free; builds may run out of space.`,
      suggestions: ['Free space or expect builds to fail when dependencies are installed.'],
    };
  }

  return { name: 'Disk space', status: 'ok', detail: `${formatBytes(free)} free` };
}

async function checkConfiguration(
  cwd: string,
  env: Record<string, string | undefined>,
): Promise<DoctorCheck> {
  let configPath: string | undefined;
  try {
    configPath = await resolveConfigFile(cwd, env.CLEANSTACK_CONFIG);
  } catch (error) {
    return {
      name: 'Configuration',
      status: 'fail',
      detail: error instanceof Error ? error.message : String(error),
      suggestions: ['Check the path in CLEANSTACK_CONFIG.'],
    };
  }

  if (configPath === undefined) {
    return {
      name: 'Configuration',
      status: 'info',
      detail: 'No configuration file found; built-in defaults will be used.',
      suggestions: ['Create .cleanstackrc.yml in this directory to share defaults with your team.'],
    };
  }

  try {
    await new ConfigLoader().loadDefaults({ cwd, configPath, env });
    return { name: 'Configuration', status: 'ok', detail: configPath };
  } catch (error) {
    if (error instanceof ZodError) {
      return {
        name: 'Configuration',
        status: 'fail',
        detail: `Invalid configuration in ${configPath}:\n${formatZodError(error)}`,
        suggestions: [
          'Run "cleanstack config validate" for the same report.',
          'Fix the highlighted fields and run doctor again.',
        ],
      };
    }
    return {
      name: 'Configuration',
      status: 'fail',
      detail: `Could not read configuration: ${configPath}\n${
        error instanceof Error ? error.message : String(error)
      }`,
      suggestions: ['Check that the file is valid YAML, JSON, or TypeScript.'],
    };
  }
}

async function checkTemplates(templateRoot: string): Promise<DoctorCheck> {
  try {
    if (!(await stat(templateRoot)).isDirectory()) {
      throw new Error('template root is not a directory');
    }
  } catch {
    return templateFailure(templateRoot, ['the templates directory itself is missing']);
  }

  const problems: string[] = [];
  const templateFiles = new Set<string>();

  for (const pack of TEMPLATE_PACKS) {
    const packRoot = path.join(templateRoot, pack);
    const manifestPath = path.join(packRoot, 'manifest.json');
    let manifest: TemplateManifest;
    try {
      manifest = await readTemplateManifest(manifestPath);
    } catch (error) {
      problems.push(`${pack}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }

    if (manifest.files.length === 0) {
      problems.push(`${pack}: manifest declares no files`);
      continue;
    }

    for (const [index, entry] of manifest.files.entries()) {
      const label = `${pack}/manifest.json entry ${index + 1}`;
      if (typeof entry !== 'object' || entry === null) {
        problems.push(`${label}: must be an object`);
        continue;
      }
      if (typeof entry.template !== 'string' || entry.template.trim() === '') {
        problems.push(`${label}: missing a template path`);
        continue;
      }
      if (typeof entry.destination !== 'string' || entry.destination.trim() === '') {
        problems.push(`${label} (${entry.template}): missing a destination`);
      }

      const templatePath = path.resolve(packRoot, entry.template);
      if (!isPathInside(packRoot, templatePath)) {
        problems.push(`${label}: template path escapes the pack (${entry.template})`);
        continue;
      }
      if (await fileExists(templatePath)) {
        templateFiles.add(templatePath);
      } else {
        problems.push(`${pack}/${entry.template}: template file is missing`);
      }
    }
  }

  if (problems.length > 0) {
    return templateFailure(templateRoot, problems);
  }

  return {
    name: 'Templates',
    status: 'ok',
    detail: `Built-in templates: ${TEMPLATE_PACKS.length} packs, ${templateFiles.size} files (${templateRoot})`,
  };
}

/** Parses a built-in manifest and rejects shapes the renderer cannot use. */
async function readTemplateManifest(manifestPath: string): Promise<TemplateManifest> {
  let contents: string;
  try {
    contents = await readFile(manifestPath, 'utf8');
  } catch {
    throw new Error('manifest.json is missing');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(contents));
  } catch {
    throw new Error('manifest.json is not valid JSON');
  }

  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !Array.isArray((parsed as { files?: unknown }).files)
  ) {
    throw new Error('manifest.json must declare a "files" array');
  }

  return parsed as TemplateManifest;
}

function templateFailure(templateRoot: string, problems: string[]): DoctorCheck {
  const shown = problems
    .slice(0, MAX_TEMPLATE_PROBLEMS)
    .map((problem) => `  - ${problem}`)
    .join('\n');
  const remaining = problems.length - MAX_TEMPLATE_PROBLEMS;
  const details = remaining > 0 ? `${shown}\n  - ...and ${remaining} more` : shown;

  return {
    name: 'Templates',
    status: 'fail',
    detail: `Built-in templates are missing or incomplete: ${templateRoot}\n${details}`,
    suggestions: [
      'Reinstall CleanStack (for example "npm install -g cleanstack-generator").',
      'If running from source, run "npm run build" and try again.',
      'Run "cleanstack templates list" to inspect the template packs that resolve.',
    ],
  };
}

async function detectProject(cwd: string): Promise<GeneratedProject | undefined> {
  try {
    return await locateGeneratedProject({ cwd });
  } catch {
    return undefined;
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile();
  } catch {
    return false;
  }
}

async function directoryExists(directoryPath: string): Promise<boolean> {
  try {
    return (await stat(directoryPath)).isDirectory();
  } catch {
    return false;
  }
}

function displayDirectory(frontend: NonNullable<GeneratedProject['frontend']>): string {
  return frontend.relativeDirectory === '.'
    ? path.basename(frontend.directory)
    : frontend.relativeDirectory;
}

function diskSpaceInspectionHint(): string {
  return process.platform === 'win32'
    ? 'Open Settings > System > Storage, or run "Get-PSDrive" in PowerShell, to inspect free disk space.'
    : 'Run "df -h ." to inspect free disk space manually.';
}

function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const rounded = unit === 0 || value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded} ${units[unit]}`;
}

function parseJavaMajor(output: string): number | undefined {
  const main = /version "(\d+)(?:\.(\d+))?/.exec(output);
  if (main === null) return undefined;
  const major = Number(main[1]);
  if (major === 1 && main[2] !== undefined) {
    // Legacy version strings such as "1.8.0_402".
    return Number(main[2]);
  }
  return major;
}

function labelFor(tool: 'maven' | 'gradle'): string {
  return tool === 'maven' ? 'Maven' : 'Gradle';
}

function printReport(logger: Logger, report: DoctorReport): void {
  logger.info('CleanStack doctor');
  logger.info('');
  for (const check of report.checks) {
    const [first, ...rest] = check.detail.split('\n');
    logger.info(`${iconFor(check.status)} ${check.name}: ${first ?? ''}`);
    for (const line of rest) logger.info(`   ${line}`);
    for (const suggestion of check.suggestions ?? []) {
      logger.info(`   Hint: ${suggestion}`);
    }
  }

  logger.info('');
  const summary = [`${report.passed} passed`];
  if (report.warnings > 0) {
    summary.push(`${report.warnings} warning${report.warnings === 1 ? '' : 's'}`);
  }
  if (report.failures > 0) {
    summary.push(`${report.failures} failed`);
  }
  logger.info(`${summary.join(', ')}.`);

  if (report.failures > 0) {
    logger.info('Fix the failed checks, then run "cleanstack doctor" again.');
  } else if (report.warnings > 0) {
    logger.info(
      'Warnings do not block generation, but may prevent the generated project from building.',
    );
  } else {
    logger.info('Everything looks good.');
  }
}

function iconFor(status: DoctorCheckStatus): string {
  switch (status) {
    case 'ok':
      return '✔';
    case 'warn':
      return '⚠';
    case 'fail':
      return '✖';
    case 'info':
      return 'ℹ';
  }
}
