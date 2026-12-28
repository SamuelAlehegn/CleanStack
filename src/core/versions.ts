import { CleanStackError } from '../utils/errors.js';

/** JDK majors the generator can target. */
export const JAVA_VERSIONS = [17, 21, 25] as const;
export type JavaVersion = (typeof JAVA_VERSIONS)[number];

/** Spring Boot minor lines; the exact patch is pinned by the release metadata. */
export const SPRING_BOOT_LINES = ['3.5', '4.0', '4.1'] as const;
export type SpringBootLine = (typeof SPRING_BOOT_LINES)[number];

/** Angular majors the generator can target. */
export const ANGULAR_VERSIONS = [20, 21, 22] as const;
export type AngularVersion = (typeof ANGULAR_VERSIONS)[number];

export const VERSION_KEYWORDS = ['latest', 'lts'] as const;
export type VersionKeyword = (typeof VERSION_KEYWORDS)[number];

/** A user-supplied version, before keyword resolution. */
export type Requested<T> = T | VersionKeyword;

/** Version input as it appears in CLI flags and configuration files. */
export interface RequestedVersions {
  java?: Requested<JavaVersion>;
  springBoot?: Requested<SpringBootLine>;
  angular?: Requested<AngularVersion>;
}

/**
 * A complete, validated version selection. Every value is concrete, so
 * generation code can persist and use it without resolving keywords again.
 */
export interface VersionConfig {
  java: JavaVersion;
  springBoot: SpringBootLine;
  angular: AngularVersion;
}

/** Alias kept for callers that describe the value as "resolved" versions. */
export type ResolvedVersions = VersionConfig;

/**
 * Baseline toolchain used when no versions are supplied. Keeping it here
 * means the matrix, CLI defaults, and configuration schemas share one value.
 */
export const DEFAULT_VERSION_CONFIG: VersionConfig = {
  java: 21,
  springBoot: '4.1',
  angular: 22,
};

export type SupportLevel = 'default' | 'supported' | 'legacy';

/**
 * Language-level features a template may use for a given Java target. Flags
 * describe finalized language features only; the generator never enables
 * preview language features in a generated build.
 */
export interface JavaLanguageFeatures {
  records: boolean;
  sealedTypes: boolean;
  switchExpressions: boolean;
  textBlocks: boolean;
  patternMatchingForSwitch: boolean;
  recordPatterns: boolean;
  virtualThreads: boolean;
  sequencedCollections: boolean;
  unnamedVariablesAndPatterns: boolean;
  moduleImportDeclarations: boolean;
  scopedValues: boolean;
  flexibleConstructorBodies: boolean;
  compactSourceFiles: boolean;
}

/**
 * Build tooling that must understand the target class-file version. Runtime
 * dependencies stay owned by the Spring Boot BOM, so they are not duplicated
 * here.
 */
export interface JavaBuildTooling {
  /** maven-compiler-plugin release that understands the selected Java target. */
  mavenCompilerPlugin: string;
  /** Gradle version used by generated Docker images and documented requirements. */
  gradle: string;
}

export interface JavaRelease {
  version: JavaVersion;
  /** Value passed to javac as `--release`, Maven `release`, and Gradle `options.release`. */
  release: number;
  support: SupportLevel;
  build: JavaBuildTooling;
  features: JavaLanguageFeatures;
}

export interface SpringBootRelease {
  line: SpringBootLine;
  /** Exact patch the generator pins; resolution keys off `line`, not the patch. */
  version: string;
  /** springdoc-openapi line built for this Spring Boot line. */
  springdocVersion: string;
  java: readonly JavaVersion[];
  support: SupportLevel;
}

/** Test tooling that changes with the Angular major. */
export interface AngularTestTooling {
  /** Vitest range for majors that use the `@angular/build:unit-test` runner. */
  vitest?: string;
  /** DOM environment required by Vitest. */
  jsdom?: string;
}

export interface AngularRelease {
  major: AngularVersion;
  /** Minor range written to the generated package.json, for example `^22.2.0`. */
  version: string;
  /** Node engine range copied from the upstream package metadata. */
  node: string;
  /** TypeScript range accepted by the Angular compiler. */
  typescript: string;
  /** Unit-test runner used by the generated workspace. */
  testRunner: 'karma' | 'vitest';
  /**
   * Whether the app must register `provideZonelessChangeDetection()` itself.
   * Newer Angular majors enable zoneless change detection for new apps.
   */
  zoneless: 'provider' | 'default';
  testTooling: AngularTestTooling;
  support: SupportLevel;
}

export interface CompatibilityMatrix {
  schemaVersion: 1;
  /** Date the upstream support windows were last verified. */
  verifiedOn: string;
  defaults: VersionConfig;
  keywords: Record<VersionKeyword, VersionConfig>;
  java: readonly JavaRelease[];
  springBoot: readonly SpringBootRelease[];
  angular: readonly AngularRelease[];
}

/**
 * Java language levels the generator understands. Templates read these flags
 * instead of comparing raw version numbers, so adding a JDK does not require
 * touching every conditional.
 */
export const JAVA_RELEASES: readonly JavaRelease[] = [
  {
    version: 17,
    release: 17,
    support: 'legacy',
    build: { mavenCompilerPlugin: '3.13.0', gradle: '8.14.3' },
    features: {
      records: true,
      sealedTypes: true,
      switchExpressions: true,
      textBlocks: true,
      patternMatchingForSwitch: false,
      recordPatterns: false,
      virtualThreads: false,
      sequencedCollections: false,
      unnamedVariablesAndPatterns: false,
      moduleImportDeclarations: false,
      scopedValues: false,
      flexibleConstructorBodies: false,
      compactSourceFiles: false,
    },
  },
  {
    version: 21,
    release: 21,
    support: 'default',
    build: { mavenCompilerPlugin: '3.13.0', gradle: '8.14.3' },
    features: {
      records: true,
      sealedTypes: true,
      switchExpressions: true,
      textBlocks: true,
      patternMatchingForSwitch: true,
      recordPatterns: true,
      virtualThreads: true,
      sequencedCollections: true,
      unnamedVariablesAndPatterns: false,
      moduleImportDeclarations: false,
      scopedValues: false,
      flexibleConstructorBodies: false,
      compactSourceFiles: false,
    },
  },
  {
    version: 25,
    release: 25,
    support: 'supported',
    build: { mavenCompilerPlugin: '3.14.1', gradle: '9.1.0' },
    features: {
      records: true,
      sealedTypes: true,
      switchExpressions: true,
      textBlocks: true,
      patternMatchingForSwitch: true,
      recordPatterns: true,
      virtualThreads: true,
      sequencedCollections: true,
      unnamedVariablesAndPatterns: true,
      moduleImportDeclarations: true,
      scopedValues: true,
      flexibleConstructorBodies: true,
      compactSourceFiles: true,
    },
  },
];

/**
 * Single source of truth for supported toolchains and the `latest` / `lts`
 * profiles. Updating it is a generator release; nothing is fetched at runtime.
 */
export const COMPATIBILITY_MATRIX: CompatibilityMatrix = {
  schemaVersion: 1,
  verifiedOn: '2026-11-16',
  defaults: DEFAULT_VERSION_CONFIG,
  keywords: {
    // Newest supported entry in each dimension.
    latest: { java: 25, springBoot: '4.1', angular: 22 },
    // Conservative profile: previous supported line in each dimension. Only
    // Java has a formal upstream LTS; see the support profiles in docs/VERSIONS.md.
    lts: { java: 21, springBoot: '4.0', angular: 21 },
  },
  java: JAVA_RELEASES,
  springBoot: [
    // Patch values are pinned per generator release; the resolver keys off the line.
    // springdoc 2.x tracks Spring Boot 3; springdoc 3.0 and 3.2 target Boot 4.0 and 4.1.
    {
      line: '3.5',
      version: '3.5.6',
      springdocVersion: '2.8.13',
      java: [17, 21],
      support: 'legacy',
    },
    {
      line: '4.0',
      version: '4.0.6',
      springdocVersion: '3.0.3',
      java: [21, 25],
      support: 'supported',
    },
    {
      line: '4.1',
      version: '4.1.2',
      springdocVersion: '3.2.0',
      java: [21, 25],
      support: 'default',
    },
  ],
  angular: [
    {
      major: 20,
      version: '^20.3.0',
      node: '^20.19.0 || ^22.12.0 || >=24.0.0',
      typescript: '~5.9.2',
      testRunner: 'karma',
      zoneless: 'provider',
      testTooling: {},
      support: 'legacy',
    },
    {
      major: 21,
      version: '^21.2.0',
      node: '^20.19.0 || ^22.12.0 || >=24.0.0',
      typescript: '~5.9.2',
      testRunner: 'vitest',
      zoneless: 'default',
      testTooling: { vitest: '^4.0.8', jsdom: '^28.0.0' },
      support: 'supported',
    },
    {
      major: 22,
      version: '^22.2.0',
      node: '^22.22.3 || ^24.15.0 || ^26.0.0',
      typescript: '~6.0.2',
      testRunner: 'vitest',
      zoneless: 'default',
      testTooling: { vitest: '^5.0.0', jsdom: '^30.0.0' },
      support: 'default',
    },
  ],
};

export interface ToolchainContext {
  java: {
    version: JavaVersion;
    release: number;
    build: JavaBuildTooling;
    features: JavaLanguageFeatures;
  };
  springBoot: { line: SpringBootLine; version: string; springdocVersion: string };
  angular: {
    major: AngularVersion;
    version: string;
    node: string;
    typescript: string;
    testRunner: AngularRelease['testRunner'];
    zoneless: AngularRelease['zoneless'];
    testTooling: AngularTestTooling;
  };
}

export type TemplatePack = 'spring-boot' | 'angular' | 'project';

export type VersionValidationIssueCode =
  | 'unsupported-java'
  | 'unsupported-spring-boot'
  | 'unsupported-angular'
  | 'incompatible-java-spring-boot';

export interface VersionValidationIssue {
  code: VersionValidationIssueCode;
  message: string;
  suggestions: string[];
}

export interface VersionValidationResult {
  valid: boolean;
  errors: VersionValidationIssue[];
  /** Reserved for environment checks such as the local Node version. */
  warnings: VersionValidationIssue[];
}

export function isVersionKeyword(value: unknown): value is VersionKeyword {
  return value === 'latest' || value === 'lts';
}

export function getSpringBootRelease(line: SpringBootLine): SpringBootRelease {
  const release = COMPATIBILITY_MATRIX.springBoot.find((candidate) => candidate.line === line);
  if (release === undefined) {
    throw new Error(`Compatibility matrix is missing Spring Boot ${line}.`);
  }
  return release;
}

export function getJavaRelease(version: JavaVersion): JavaRelease {
  const release = COMPATIBILITY_MATRIX.java.find((candidate) => candidate.version === version);
  if (release === undefined) {
    throw new Error(`Compatibility matrix is missing Java ${version}.`);
  }
  return release;
}

export function getAngularRelease(major: AngularVersion): AngularRelease {
  const release = COMPATIBILITY_MATRIX.angular.find((candidate) => candidate.major === major);
  if (release === undefined) {
    throw new Error(`Compatibility matrix is missing Angular ${major}.`);
  }
  return release;
}

/**
 * Resolves user input to concrete versions and validates the result. The
 * returned object never contains a keyword, so downstream code cannot
 * accidentally persist `"latest"` into project metadata.
 */
export function resolveVersions(requested: RequestedVersions = {}): VersionConfig {
  const versions: VersionConfig = {
    java: resolveJavaVersion(requested.java),
    springBoot: resolveSpringBootLine(requested.springBoot),
    angular: resolveAngularVersion(requested.angular),
  };

  assertSupportedVersions(versions);
  return versions;
}

/** Resolves one Java request (including `latest` / `lts`) without touching the other dimensions. */
export function resolveJavaVersion(requested?: Requested<JavaVersion>): JavaVersion {
  return resolveRequestedVersion(
    'Java',
    requested,
    JAVA_VERSIONS,
    COMPATIBILITY_MATRIX.defaults.java,
    {
      latest: COMPATIBILITY_MATRIX.keywords.latest.java,
      lts: COMPATIBILITY_MATRIX.keywords.lts.java,
    },
  );
}

/** Resolves one Spring Boot request (including `latest` / `lts`). */
export function resolveSpringBootLine(requested?: Requested<SpringBootLine>): SpringBootLine {
  return resolveRequestedVersion(
    'Spring Boot',
    requested,
    SPRING_BOOT_LINES,
    COMPATIBILITY_MATRIX.defaults.springBoot,
    {
      latest: COMPATIBILITY_MATRIX.keywords.latest.springBoot,
      lts: COMPATIBILITY_MATRIX.keywords.lts.springBoot,
    },
  );
}

/** Resolves one Angular request (including `latest` / `lts`). */
export function resolveAngularVersion(requested?: Requested<AngularVersion>): AngularVersion {
  return resolveRequestedVersion(
    'Angular',
    requested,
    ANGULAR_VERSIONS,
    COMPATIBILITY_MATRIX.defaults.angular,
    {
      latest: COMPATIBILITY_MATRIX.keywords.latest.angular,
      lts: COMPATIBILITY_MATRIX.keywords.lts.angular,
    },
  );
}

function resolveRequestedVersion<T extends string | number>(
  label: string,
  requested: Requested<T> | undefined,
  supported: readonly T[],
  fallback: T,
  keywords: Record<VersionKeyword, T>,
): T {
  if (requested === undefined) return fallback;
  if (isVersionKeyword(requested)) return keywords[requested];
  if (!supported.includes(requested)) {
    throw new CleanStackError(`Unsupported ${label} version: ${String(requested)}.`, {
      suggestions: [
        `Use one of: ${supported.join(', ')}, latest, lts.`,
        'Run "cleanstack versions" to see the compatibility matrix.',
      ],
    });
  }
  return requested;
}

/**
 * Validates a resolved toolchain without throwing. Use this for interactive
 * feedback; use {@link assertSupportedVersions} at command boundaries.
 */
export function validateVersions(versions: VersionConfig): VersionValidationResult {
  const errors: VersionValidationIssue[] = [];

  if (!JAVA_VERSIONS.includes(versions.java)) {
    errors.push(unsupportedIssue('unsupported-java', 'Java', versions.java, JAVA_VERSIONS));
  }

  const springBoot = COMPATIBILITY_MATRIX.springBoot.find(
    (release) => release.line === versions.springBoot,
  );
  if (springBoot === undefined) {
    errors.push(
      unsupportedIssue(
        'unsupported-spring-boot',
        'Spring Boot',
        versions.springBoot,
        SPRING_BOOT_LINES,
      ),
    );
  } else if (!springBoot.java.includes(versions.java)) {
    const compatibleLines = COMPATIBILITY_MATRIX.springBoot
      .filter((release) => release.java.includes(versions.java))
      .map((release) => release.line);
    const suggestions = [
      `Use Java ${joinAlternatives(springBoot.java)} with Spring Boot ${springBoot.line}.`,
    ];
    if (compatibleLines.length > 0) {
      suggestions.push(
        `Use Spring Boot ${joinAlternatives(compatibleLines)} with Java ${versions.java}.`,
      );
    }
    errors.push({
      code: 'incompatible-java-spring-boot',
      message: `Spring Boot ${versions.springBoot} does not support Java ${versions.java}. Supported Java versions for Spring Boot ${versions.springBoot}: ${springBoot.java.join(', ')}.`,
      suggestions,
    });
  }

  if (!ANGULAR_VERSIONS.includes(versions.angular)) {
    errors.push(
      unsupportedIssue('unsupported-angular', 'Angular', versions.angular, ANGULAR_VERSIONS),
    );
  }

  return { valid: errors.length === 0, errors, warnings: [] };
}

/** Throws a {@link CleanStackError} with suggestions when the toolchain is invalid. */
export function assertSupportedVersions(versions: VersionConfig): void {
  const result = validateVersions(versions);
  if (result.valid) return;

  const message = [
    `Unsupported toolchain: ${formatVersions(versions)}.`,
    ...result.errors.map((issue) => issue.message),
  ].join('\n\n');
  const suggestions = [...new Set(result.errors.flatMap((issue) => issue.suggestions))];
  suggestions.push('Run "cleanstack versions" to see the compatibility matrix.');

  throw new CleanStackError(message, { suggestions });
}

export function formatVersions(versions: VersionConfig): string {
  return `Java ${versions.java} + Spring Boot ${versions.springBoot} + Angular ${versions.angular}`;
}

/**
 * Ordered overlay tags for the template engine. Runtime lines come before
 * language lines so a Spring Boot-specific file wins over a Java-specific one.
 * `new TemplateEngine({ versions })` applies these per pack automatically.
 */
export function versionVariants(versions: VersionConfig, pack: TemplatePack): string[] {
  if (pack === 'spring-boot') {
    return [`spring-boot-${versions.springBoot}`, `java-${versions.java}`];
  }
  if (pack === 'angular') {
    return [`angular-${versions.angular}`];
  }
  return [];
}

export function buildToolchainContext(versions: VersionConfig): ToolchainContext {
  const java = getJavaRelease(versions.java);
  const springBoot = getSpringBootRelease(versions.springBoot);
  const angular = getAngularRelease(versions.angular);
  return {
    java: {
      version: java.version,
      release: java.release,
      build: java.build,
      features: java.features,
    },
    springBoot: {
      line: springBoot.line,
      version: springBoot.version,
      springdocVersion: springBoot.springdocVersion,
    },
    angular: {
      major: angular.major,
      version: angular.version,
      node: angular.node,
      typescript: angular.typescript,
      testRunner: angular.testRunner,
      zoneless: angular.zoneless,
      testTooling: angular.testTooling,
    },
  };
}

function unsupportedIssue(
  code: VersionValidationIssueCode,
  label: string,
  value: string | number,
  supported: readonly (string | number)[],
): VersionValidationIssue {
  return {
    code,
    message: `Unsupported ${label} version: ${String(value)}. Supported versions: ${supported.join(', ')}.`,
    suggestions: [`Use one of: ${supported.join(', ')}, latest, lts.`],
  };
}

function joinAlternatives(values: readonly (string | number)[]): string {
  const last = values[values.length - 1];
  if (values.length === 0 || last === undefined) return values.join('');
  if (values.length === 1) return String(last);
  return `${values.slice(0, -1).join(', ')} or ${last}`;
}
