import Handlebars from 'handlebars';
import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ensureWithinRoot,
  isMissingPath,
  pathSegmentProblem,
  resolveWithinRoot,
} from '../utils/path-safety.js';
import { CleanStackError } from '../utils/errors.js';
import {
  buildToolchainContext,
  versionVariants,
  type TemplatePack,
  type VersionConfig,
} from '../core/versions.js';
import {
  lineEndingForFile,
  normalizeLineEndings,
  stripBom,
  type LineEnding,
} from '../utils/text.js';

export interface TemplateEngineOptions {
  /** Root of the project whose templates are rendered. Defaults to process.cwd(). */
  projectRoot?: string;
  /** User template directory. Defaults to ~/.cleanstack/templates. */
  userTemplatesDir?: string;
  /** Built-in template directory. Defaults to <package-root>/templates. */
  builtInTemplatesDir?: string;
  /** File extension used when a template name has no extension. Defaults to .hbs. */
  extension?: string;
  /**
   * Resolved toolchain selection. Drives version-overlay lookup and, unless the
   * render context already provides them, adds `versions` and `toolchain`.
   */
  versions?: VersionConfig;
  /**
   * Explicit ordered overlay tags such as ['spring-boot-4.1', 'java-21'].
   * Overrides the tags derived from `versions`; intended for custom packs and
   * direct engine use. Most callers pass `versions` instead.
   */
  variants?: readonly string[];
}

export class TemplateNotFoundError extends CleanStackError {
  readonly templateName: string;
  readonly searchedPaths: string[];

  constructor(templateName: string, searchedPaths: string[]) {
    super(
      `Template "${templateName}" was not found. Searched:\n${searchedPaths
        .map((filePath) => `  - ${filePath}`)
        .join('\n')}`,
      {
        suggestions: [
          'Run "cleanstack templates list" to see the available templates and where they resolve from.',
          'Run "cleanstack templates init" to copy the built-in templates into the project.',
        ],
      },
    );
    this.name = 'TemplateNotFoundError';
    this.templateName = templateName;
    this.searchedPaths = searchedPaths;
  }
}

interface ResolvedTemplate {
  filePath: string;
  root: string;
  /** Version overlay tag that matched, or undefined for a shared template. */
  variant?: string;
}

type HandlebarsEnvironment = ReturnType<typeof Handlebars.create>;
type CompiledTemplate = ReturnType<typeof Handlebars.compile>;

interface CompiledTemplateCacheEntry {
  compiled: CompiledTemplate;
  mtimeMs: number;
  size: number;
}

export type TemplateOverrideLocation = 'project' | 'user' | 'built-in';

export interface ResolvedTemplateLocation {
  /** Absolute file path of the template that will be rendered. */
  filePath: string;
  /** Which override level the template was found at, in precedence order. */
  location: TemplateOverrideLocation;
  /** The override root directory that supplied the template. */
  rootDir: string;
  /** Version overlay tag that supplied the template, when one matched. */
  variant?: string;
}

const DEFAULT_EXTENSION = '.hbs';
/** Shipped template packs, used as the final fallback of the override chain. */
export const BUILT_IN_TEMPLATE_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../templates',
);

/** Renders Handlebars templates without writing to the filesystem. */
export class TemplateEngine {
  private readonly roots: string[];
  private readonly extension: string;
  private readonly versions: VersionConfig | undefined;
  private readonly variants: string[];
  /**
   * One Handlebars environment per engine, so helpers and partials are
   * registered once instead of on every render.
   */
  private environment: Promise<HandlebarsEnvironment> | undefined;
  /** Compiled templates keyed by resolved file path, validated by mtime and size. */
  private readonly compiledTemplates = new Map<string, CompiledTemplateCacheEntry>();
  /** Concurrent renders of the same template share one compilation. */
  private readonly pendingCompilations = new Map<string, Promise<CompiledTemplate>>();

  constructor(options: TemplateEngineOptions = {}) {
    const projectRoot = path.resolve(options.projectRoot ?? process.cwd());
    const userTemplatesDir = path.resolve(
      options.userTemplatesDir ?? path.join(getUserHome(), '.cleanstack', 'templates'),
    );
    const builtInTemplatesDir = path.resolve(options.builtInTemplatesDir ?? BUILT_IN_TEMPLATE_ROOT);

    this.roots = [
      path.join(projectRoot, '.cleanstack', 'templates'),
      userTemplatesDir,
      builtInTemplatesDir,
    ];
    this.extension = normalizeExtension(options.extension ?? DEFAULT_EXTENSION);
    this.versions = options.versions;
    this.variants = normalizeVariants(options.variants);
  }

  /**
   * Render a template by relative name. Project templates take precedence over user
   * templates, which take precedence over the built-in templates.
   */
  async render(templateName: string, context: Record<string, unknown>): Promise<string> {
    const resolved = await this.resolveTemplate(templateName);

    try {
      // Generated source code must not be HTML-escaped.
      const compiled = await this.getCompiledTemplate(resolved.filePath);
      const rendered = stripBom(compiled(this.withVersionContext(context)));
      return normalizeLineEndings(
        rendered,
        lineEndingForTemplate(resolved.filePath, this.extension),
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Failed to render template "${templateName}" (${resolved.filePath}): ${detail}`,
        {
          cause: error,
        },
      );
    }
  }

  /**
   * Drops compiled templates, cached partials, and helper registrations.
   * Long-running embedders call this after editing template files in place;
   * the CLI creates a fresh engine per command and rarely needs it.
   */
  clearCache(): void {
    this.compiledTemplates.clear();
    this.pendingCompilations.clear();
    this.environment = undefined;
  }

  /**
   * Finds the file that would back a single template and reports where it came
   * from, without rendering it. Callers use this for discovery, diffing, and
   * diagnostics on top of the override chain.
   */
  async resolve(templateName: string): Promise<ResolvedTemplateLocation> {
    const resolved = await this.resolveTemplate(templateName);
    const index = this.roots.indexOf(resolved.root);
    const location: TemplateOverrideLocation =
      index === 0 ? 'project' : index === 1 ? 'user' : 'built-in';
    return {
      filePath: resolved.filePath,
      location,
      rootDir: resolved.root,
      ...(resolved.variant === undefined ? {} : { variant: resolved.variant }),
    };
  }

  private async resolveTemplate(templateName: string): Promise<ResolvedTemplate> {
    const relativeName = normalizeTemplateName(templateName, this.extension);
    const variants = this.variantsFor(relativeName);
    const searchedPaths: string[] = [];

    for (const root of this.roots) {
      // Within one root the versioned file wins over the shared file. Across
      // roots the existing project > user > built-in precedence is preserved.
      for (const candidate of versionedTemplatePaths(relativeName, variants)) {
        // Symlinks are followed for reads, but must stay inside the template root.
        const filePath = await resolveWithinRoot(root, candidate.relativePath);
        searchedPaths.push(filePath);
        if (await isFile(filePath)) {
          return { filePath, root, variant: candidate.variant };
        }
      }

      const filePath = await resolveWithinRoot(root, relativeName);
      searchedPaths.push(filePath);
      if (await isFile(filePath)) return { filePath, root };
    }

    throw new TemplateNotFoundError(templateName, searchedPaths);
  }

  /**
   * Resolves overlays per pack when `versions` is supplied: Spring Boot
   * templates only see `spring-boot-*` / `java-*` overlays, Angular templates
   * only see `angular-*`. Explicit `variants` are used verbatim.
   */
  private variantsFor(relativeName: string): readonly string[] {
    if (this.variants.length > 0) return this.variants;
    if (this.versions === undefined) return [];

    const pack = relativeName.split(path.sep)[0];
    if (pack !== undefined && isTemplatePack(pack)) {
      return versionVariants(this.versions, pack);
    }
    return allVersionVariants(this.versions);
  }

  /** Adds resolved version data to direct renders that do not supply it. */
  private withVersionContext(context: Record<string, unknown>): Record<string, unknown> {
    if (this.versions === undefined) return context;
    if (context.versions !== undefined && context.toolchain !== undefined) return context;

    const versions = (context.versions as VersionConfig | undefined) ?? this.versions;
    return {
      ...context,
      versions,
      toolchain: context.toolchain ?? buildToolchainContext(versions),
    };
  }

  /**
   * Returns a compiled template, reusing it while the source file is unchanged.
   * The stat check keeps the cache correct for watch modes and web sessions
   * where an override may be edited between renders.
   */
  private async getCompiledTemplate(filePath: string): Promise<CompiledTemplate> {
    const fileStats = await stat(filePath);
    const cached = this.compiledTemplates.get(filePath);
    if (cached && cached.mtimeMs === fileStats.mtimeMs && cached.size === fileStats.size) {
      return cached.compiled;
    }

    const pending = this.pendingCompilations.get(filePath);
    if (pending) return pending;

    const compilation = (async () => {
      const source = stripBom(await readFile(filePath, 'utf8'));
      const handlebars = await this.getEnvironment();
      const compiled = handlebars.compile(source, { strict: true, noEscape: true });
      this.compiledTemplates.set(filePath, {
        compiled,
        mtimeMs: fileStats.mtimeMs,
        size: fileStats.size,
      });
      return compiled;
    })();

    this.pendingCompilations.set(filePath, compilation);
    try {
      return await compilation;
    } finally {
      this.pendingCompilations.delete(filePath);
    }
  }

  private getEnvironment(): Promise<HandlebarsEnvironment> {
    this.environment ??= (async () => {
      const handlebars = Handlebars.create();
      registerHelpers(handlebars);
      await this.registerPartials(handlebars);
      return handlebars;
    })().catch((error: unknown) => {
      // A failed initialization must not poison the engine; the next render retries.
      this.environment = undefined;
      throw error;
    });
    return this.environment;
  }

  private async registerPartials(handlebars: HandlebarsEnvironment): Promise<void> {
    const registered = new Set<string>();
    const variants = this.partialVariants();

    // First registration wins, so the roots' configured priority is preserved.
    for (const root of this.roots) {
      const partialRoot = path.join(root, 'partials');
      await ensureWithinRoot(root, partialRoot, path.join('partials'));
      const versionsRoot = path.join(partialRoot, 'versions');

      // Within a root, versioned partials register before shared partials.
      // Across roots, project shared still beats user versioned because roots
      // are traversed in precedence order.
      for (const variant of variants) {
        const variantRoot = path.join(versionsRoot, variant);
        const requested = path.join('partials', 'versions', variant);
        await ensureWithinRoot(root, variantRoot, requested);
        await registerPartialDirectory(
          handlebars,
          variantRoot,
          variantRoot,
          this.extension,
          registered,
        );
      }

      // The reserved "versions" directory is not a partial namespace itself.
      await registerPartialDirectory(
        handlebars,
        partialRoot,
        partialRoot,
        this.extension,
        registered,
        new Set([versionsRoot]),
      );
    }
  }

  /** Overlay tags used to look up partials. Partials are pack-independent. */
  private partialVariants(): readonly string[] {
    if (this.variants.length > 0) return this.variants;
    if (this.versions === undefined) return [];
    return allVersionVariants(this.versions);
  }
}

function registerHelpers(handlebars: typeof Handlebars): void {
  handlebars.registerHelper('camelCase', (value: unknown) => toCamelCase(String(value ?? '')));
  handlebars.registerHelper('pascalCase', (value: unknown) => toPascalCase(String(value ?? '')));
  handlebars.registerHelper('kebabCase', (value: unknown) =>
    toWords(String(value ?? '')).join('-'),
  );
  handlebars.registerHelper('snakeCase', (value: unknown) =>
    toWords(String(value ?? '')).join('_'),
  );
  handlebars.registerHelper('packagePath', (value: unknown) =>
    String(value ?? '')
      .split('.')
      .filter(Boolean)
      .join('/'),
  );
  handlebars.registerHelper('capitalize', (value: unknown) => {
    const text = String(value ?? '');
    return text.length === 0 ? text : text[0]!.toUpperCase() + text.slice(1);
  });
  handlebars.registerHelper('humanize', (value: unknown) => {
    const words = toWords(String(value ?? ''));
    return words
      .map((word, index) =>
        index === 0 ? word[0]!.toUpperCase() + word.slice(1).toLowerCase() : word.toLowerCase(),
      )
      .join(' ');
  });
  handlebars.registerHelper('lowercase', (value: unknown) => String(value ?? '').toLowerCase());
  handlebars.registerHelper('uppercase', (value: unknown) => String(value ?? '').toUpperCase());
  handlebars.registerHelper('pluralize', (...args: unknown[]) => pluralizeHelper(args));
  handlebars.registerHelper('eq', (left: unknown, right: unknown) => left === right);
  handlebars.registerHelper('or', (...args: unknown[]) =>
    args.filter((value) => !isHandlebarsOptions(value)).some(Boolean),
  );
  handlebars.registerHelper('isJavaBaseImport', (value: unknown) => isJavaBaseImport(value));
  handlebars.registerHelper('hasJavaBaseImport', (value: unknown) => {
    const imports = Array.isArray(value) ? value : [value];
    return imports.some((entry) => isJavaBaseImport(entry));
  });
  handlebars.registerHelper('json', (value: unknown) => {
    const serialized = JSON.stringify(value, null, 2) ?? 'undefined';
    return new Handlebars.SafeString(serialized);
  });
}

function pluralizeHelper(args: unknown[]): string {
  const values = args.filter((value) => !isHandlebarsOptions(value));
  if (typeof values[0] === 'number' && typeof values[1] === 'string') {
    return values[0] === 1 ? values[1] : pluralizeWord(values[1]);
  }
  return pluralizeWord(String(values[0] ?? ''));
}

function isHandlebarsOptions(value: unknown): boolean {
  return typeof value === 'object' && value !== null && 'hash' in value && 'data' in value;
}

/**
 * Whether a Java import is supplied by `java.base`, so a Java 25 template can
 * rely on `import module java.base` instead of repeating it. Packages outside
 * java.base stay explicit, including the java.net.http and java.util.logging
 * modules that share a prefix with java.base packages.
 */
function isJavaBaseImport(value: unknown): boolean {
  const name = String(value ?? '');
  if (name.startsWith('java.net.http.') || name.startsWith('java.util.logging.')) {
    return false;
  }
  return JAVA_BASE_PACKAGE_PREFIXES.some((prefix) => name.startsWith(prefix));
}

const JAVA_BASE_PACKAGE_PREFIXES = [
  'java.io.',
  'java.lang.',
  'java.math.',
  'java.net.',
  'java.nio.',
  'java.security.',
  'java.text.',
  'java.time.',
  'java.util.',
];

function pluralizeWord(word: string): string {
  const irregular: Record<string, string> = {
    child: 'children',
    foot: 'feet',
    mouse: 'mice',
    person: 'people',
  };
  const lower = word.toLowerCase();
  const irregularPlural = irregular[lower];
  if (irregularPlural) return matchCase(word, irregularPlural);
  if (/(s|x|z|ch|sh)$/i.test(word)) return `${word}es`;
  if (/[^aeiou]y$/i.test(word)) return `${word.slice(0, -1)}ies`;
  if (/fe$/i.test(word)) return `${word.slice(0, -2)}ves`;
  if (/f$/i.test(word)) return `${word.slice(0, -1)}ves`;
  return `${word}s`;
}

function matchCase(original: string, replacement: string): string {
  if (original === original.toUpperCase()) return replacement.toUpperCase();
  if (original[0] === original[0]?.toUpperCase()) {
    return replacement[0]!.toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

function toCamelCase(value: string): string {
  const words = toWords(value);
  return words
    .map((word, index) =>
      index === 0 ? word.toLowerCase() : word[0]!.toUpperCase() + word.slice(1).toLowerCase(),
    )
    .join('');
}

function toPascalCase(value: string): string {
  return toWords(value)
    .map((word) => word[0]!.toUpperCase() + word.slice(1).toLowerCase())
    .join('');
}

function toWords(value: string): string[] {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
}

interface VersionedTemplatePath {
  variant: string;
  relativePath: string;
}

/**
 * Builds the overlay candidates for one template name. Names are pack-relative
 * (`spring-boot/build/pom.xml.hbs`), so the overlay lives next to the pack:
 * `<pack>/versions/<variant>/<path>`. Extensionless names keep the same rule.
 */
function versionedTemplatePaths(
  relativeName: string,
  variants: readonly string[],
): VersionedTemplatePath[] {
  if (variants.length === 0) return [];

  const segments = relativeName.split(path.sep);
  const pack = segments.length > 1 ? segments[0]! : undefined;
  const rest = pack === undefined ? relativeName : segments.slice(1).join(path.sep);

  return variants.map((variant) => ({
    variant,
    relativePath:
      pack === undefined
        ? path.join('versions', variant, rest)
        : path.join(pack, 'versions', variant, rest),
  }));
}

/**
 * Validates the explicit overlay tags. Tags become path segments, so they must
 * be portable single segments; duplicates keep their first position.
 */
function normalizeVariants(variants: readonly string[] | undefined): string[] {
  const normalized: string[] = [];
  const seen = new Set<string>();

  for (const variant of variants ?? []) {
    const value = variant.trim();
    const problem = pathSegmentProblem(value);
    if (problem) {
      throw new TypeError(`Invalid template variant "${variant}": ${problem}.`);
    }
    if (seen.has(value)) continue;
    seen.add(value);
    normalized.push(value);
  }

  return normalized;
}

function isTemplatePack(value: string): value is TemplatePack {
  return value === 'spring-boot' || value === 'angular' || value === 'project';
}

/** All overlay tags a project can activate, in runtime-before-language order. */
function allVersionVariants(versions: VersionConfig): string[] {
  return [
    ...new Set([
      ...versionVariants(versions, 'spring-boot'),
      ...versionVariants(versions, 'angular'),
    ]),
  ];
}

async function isFile(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile();
  } catch (error) {
    if (!isMissingPath(error)) throw error;
    return false;
  }
}

async function registerPartialDirectory(
  handlebars: HandlebarsEnvironment,
  directory: string,
  baseDirectory: string,
  extension: string,
  registered: Set<string>,
  excludedDirectories?: ReadonlySet<string>,
): Promise<void> {
  const partialFiles = await listFiles(directory, extension, excludedDirectories);
  for (const filePath of partialFiles) {
    const relative = path.relative(baseDirectory, filePath);
    const partialName = relative.slice(0, -extension.length).split(path.sep).join('/');
    if (registered.has(partialName)) continue;

    try {
      handlebars.registerPartial(partialName, stripBom(await readFile(filePath, 'utf8')));
      registered.add(partialName);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`Unable to load partial "${partialName}" (${filePath}): ${detail}`, {
        cause: error,
      });
    }
  }
}

function normalizeTemplateName(name: string, extension: string): string {
  if (!name.trim()) throw new TypeError('Template name must not be empty.');
  const normalized = name.replace(/\\/g, '/');
  if (path.posix.isAbsolute(normalized) || normalized.split('/').includes('..')) {
    throw new TypeError(`Template name must be a relative path: "${name}".`);
  }
  return path.normalize(path.extname(normalized) ? normalized : `${normalized}${extension}`);
}

function normalizeExtension(extension: string): string {
  return extension.startsWith('.') ? extension : `.${extension}`;
}

/**
 * Template filenames mirror their destination names, apart from the trailing
 * template extension. That lets direct renders of mvnw.cmd.hbs emit CRLF just
 * like manifest-driven generation does.
 */
function lineEndingForTemplate(filePath: string, extension: string): LineEnding {
  const destination = filePath.endsWith(extension)
    ? filePath.slice(0, -extension.length)
    : filePath;
  return lineEndingForFile(destination);
}

/**
 * Home directory used for the user-level override chain. `os.homedir()` reads
 * HOME on POSIX and USERPROFILE on Windows, so redirected environments behave
 * consistently; the env fallbacks keep exotic setups working.
 */
export function getUserHome(): string {
  return homedir() || process.env.HOME || process.env.USERPROFILE || process.cwd();
}

async function listFiles(
  directory: string,
  extension: string,
  excludedDirectories: ReadonlySet<string> = new Set(),
): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (isMissingPath(error)) return [];
    throw error;
  }

  const files = await Promise.all(
    entries.map(async (entry) => {
      const entryPath = path.join(directory, entry.name);
      if (excludedDirectories.has(entryPath)) return [];
      if (entry.isDirectory()) {
        return listFiles(entryPath, extension, excludedDirectories);
      }
      return entry.isFile() && entry.name.endsWith(extension) ? [entryPath] : [];
    }),
  );
  return files.flat().sort((left, right) => left.localeCompare(right));
}
