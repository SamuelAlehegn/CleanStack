import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  ANGULAR_VERSIONS,
  COMPATIBILITY_MATRIX,
  DEFAULT_VERSION_CONFIG,
  JAVA_RELEASES,
  JAVA_VERSIONS,
  SPRING_BOOT_LINES,
  VERSION_KEYWORDS,
  assertSupportedVersions,
  buildToolchainContext,
  formatVersions,
  getAngularRelease,
  getJavaRelease,
  getSpringBootRelease,
  isVersionKeyword,
  resolveAngularVersion,
  resolveJavaVersion,
  resolveSpringBootLine,
  resolveVersions,
  validateVersions,
  versionVariants,
} from '../dist/core/versions.js';
import { CleanStackError } from '../dist/utils/errors.js';

const angularMajors = COMPATIBILITY_MATRIX.angular.map((release) => release.major);

test('accepts every supported Java and Spring Boot pair and rejects the rest', () => {
  for (const release of COMPATIBILITY_MATRIX.springBoot) {
    for (const java of JAVA_VERSIONS) {
      const versions = {
        java,
        springBoot: release.line,
        angular: COMPATIBILITY_MATRIX.defaults.angular,
      };
      const result = validateVersions(versions);

      if (release.java.includes(java)) {
        assert.equal(result.valid, true, formatVersions(versions));
        assert.deepEqual(result.errors, []);
        continue;
      }

      assert.equal(result.valid, false, formatVersions(versions));
      assert.equal(result.errors.length, 1);
      const issue = result.errors[0];
      assert.equal(issue.code, 'incompatible-java-spring-boot');
      assert.match(
        issue.message,
        new RegExp(
          `Spring Boot ${escapeRegExp(release.line)} does not support Java ${java}\\. ` +
            `Supported Java versions for Spring Boot ${escapeRegExp(release.line)}: ` +
            `${release.java.join(', ')}\\.`,
        ),
      );
      assert.ok(issue.suggestions.length > 0);
      assert.match(issue.suggestions[0], new RegExp(`Java ${joinAlternatives(release.java)}`));
    }
  }
});

test('treats every backend row and Angular major combination as supported', () => {
  for (const release of COMPATIBILITY_MATRIX.springBoot) {
    for (const java of release.java) {
      for (const angular of angularMajors) {
        const versions = { java, springBoot: release.line, angular };
        const result = validateVersions(versions);
        assert.equal(result.valid, true, formatVersions(versions));
        assert.deepEqual(result.errors, []);
        assert.deepEqual(result.warnings, []);
      }
    }
  }
});

test('reports unsupported values per dimension and explains the supported set', () => {
  const cases = [
    {
      versions: { java: 19, springBoot: '4.1', angular: 22 },
      code: 'unsupported-java',
      message: /Unsupported Java version: 19/,
      suggestion: /17, 21, 25/,
    },
    {
      versions: { java: 21, springBoot: '3.4', angular: 22 },
      code: 'unsupported-spring-boot',
      message: /Unsupported Spring Boot version: 3\.4/,
      suggestion: /3\.5, 4\.0, 4\.1/,
    },
    {
      versions: { java: 21, springBoot: '4.1', angular: 19 },
      code: 'unsupported-angular',
      message: /Unsupported Angular version: 19/,
      suggestion: /20, 21, 22/,
    },
  ];

  for (const item of cases) {
    const result = validateVersions(item.versions);
    assert.equal(result.valid, false, formatVersions(item.versions));
    const issue = result.errors.find((candidate) => candidate.code === item.code);
    assert.ok(issue, `${item.code} should be reported for ${formatVersions(item.versions)}`);
    assert.match(issue.message, item.message);
    assert.ok(issue.suggestions.some((suggestion) => item.suggestion.test(suggestion)));
  }

  const invalid = validateVersions({ java: 19, springBoot: '3.4', angular: 19 });
  assert.equal(invalid.valid, false);
  assert.deepEqual(
    invalid.errors.map((issue) => issue.code),
    ['unsupported-java', 'unsupported-spring-boot', 'unsupported-angular'],
  );
});

test('keeps the approved matrix explicit about retired lines', () => {
  assert.equal(JAVA_VERSIONS.includes(19), false);
  assert.equal(SPRING_BOOT_LINES.includes('3.4'), false);
  assert.equal(ANGULAR_VERSIONS.includes(19), false);
});

test('resolves every explicit version and keyword without leaking aliases', () => {
  for (const java of JAVA_VERSIONS) {
    assert.equal(resolveJavaVersion(java), java);
  }
  for (const springBoot of SPRING_BOOT_LINES) {
    assert.equal(resolveSpringBootLine(springBoot), springBoot);
  }
  for (const angular of ANGULAR_VERSIONS) {
    assert.equal(resolveAngularVersion(angular), angular);
  }

  for (const keyword of VERSION_KEYWORDS) {
    const profile = COMPATIBILITY_MATRIX.keywords[keyword];
    assert.equal(isVersionKeyword(keyword), true);
    assert.equal(resolveJavaVersion(keyword), profile.java);
    assert.equal(resolveSpringBootLine(keyword), profile.springBoot);
    assert.equal(resolveAngularVersion(keyword), profile.angular);
    assert.deepEqual(
      resolveVersions({ java: keyword, springBoot: keyword, angular: keyword }),
      profile,
    );
    assert.doesNotThrow(() => assertSupportedVersions(profile));
  }

  assert.deepEqual(resolveVersions({ java: 'latest', springBoot: '4.0', angular: 'lts' }), {
    java: COMPATIBILITY_MATRIX.keywords.latest.java,
    springBoot: '4.0',
    angular: COMPATIBILITY_MATRIX.keywords.lts.angular,
  });
  assert.equal(isVersionKeyword('stable'), false);
});

test('returns canonical release rows and fails loudly if the matrix drifts', () => {
  for (const release of JAVA_RELEASES) {
    assert.equal(getJavaRelease(release.version), release);
  }
  for (const release of COMPATIBILITY_MATRIX.springBoot) {
    assert.equal(getSpringBootRelease(release.line), release);
  }
  for (const release of COMPATIBILITY_MATRIX.angular) {
    assert.equal(getAngularRelease(release.major), release);
  }

  assert.throws(() => getJavaRelease(19), /Compatibility matrix is missing Java 19/);
  assert.throws(
    () => getSpringBootRelease('3.4'),
    /Compatibility matrix is missing Spring Boot 3\.4/,
  );
  assert.throws(() => getAngularRelease(19), /Compatibility matrix is missing Angular 19/);
});

test('builds a complete toolchain context for every supported combination', () => {
  for (const release of COMPATIBILITY_MATRIX.springBoot) {
    for (const java of release.java) {
      for (const angular of angularMajors) {
        const versions = { java, springBoot: release.line, angular };
        const context = buildToolchainContext(versions);
        const javaRelease = getJavaRelease(java);
        const angularRelease = getAngularRelease(angular);

        assert.equal(context.java.version, java);
        assert.equal(context.java.release, javaRelease.release);
        assert.deepEqual(context.java.build, javaRelease.build);
        assert.deepEqual(context.java.features, javaRelease.features);
        assert.deepEqual(context.springBoot, {
          line: release.line,
          version: release.version,
          springdocVersion: release.springdocVersion,
        });
        assert.deepEqual(context.angular, {
          major: angularRelease.major,
          version: angularRelease.version,
          node: angularRelease.node,
          typescript: angularRelease.typescript,
          testRunner: angularRelease.testRunner,
          zoneless: angularRelease.zoneless,
          testTooling: angularRelease.testTooling,
        });
      }
    }
  }
});

test('builds runtime-before-language overlay tags for every combination', () => {
  for (const release of COMPATIBILITY_MATRIX.springBoot) {
    for (const java of release.java) {
      for (const angular of angularMajors) {
        const versions = { java, springBoot: release.line, angular };
        assert.deepEqual(versionVariants(versions, 'spring-boot'), [
          `spring-boot-${release.line}`,
          `java-${java}`,
        ]);
        assert.deepEqual(versionVariants(versions, 'angular'), [`angular-${angular}`]);
        assert.deepEqual(versionVariants(versions, 'project'), []);
      }
    }
  }
});

test('assertSupportedVersions aggregates validation issues and actionable hints', () => {
  assert.throws(
    () => assertSupportedVersions({ java: 17, springBoot: '4.1', angular: 22 }),
    (error) => {
      assert.ok(error instanceof CleanStackError);
      assert.match(
        error.message,
        /Unsupported toolchain: Java 17 \+ Spring Boot 4\.1 \+ Angular 22/,
      );
      assert.match(error.message, /Spring Boot 4\.1 does not support Java 17/);
      assert.ok(error.suggestions.some((suggestion) => suggestion.includes('Java 21 or 25')));
      assert.ok(error.suggestions.some((suggestion) => suggestion.includes('Spring Boot 3.5')));
      assert.ok(
        error.suggestions.includes('Run "cleanstack versions" to see the compatibility matrix.'),
      );
      assert.equal(new Set(error.suggestions).size, error.suggestions.length);
      return true;
    },
  );

  assert.throws(
    () => assertSupportedVersions({ java: 19, springBoot: '3.4', angular: 19 }),
    (error) => {
      assert.ok(error instanceof CleanStackError);
      assert.match(error.message, /Unsupported Java version: 19/);
      assert.match(error.message, /Unsupported Spring Boot version: 3\.4/);
      assert.match(error.message, /Unsupported Angular version: 19/);
      return true;
    },
  );

  assert.doesNotThrow(() => assertSupportedVersions(COMPATIBILITY_MATRIX.defaults));
});

test('keeps defaults, keywords, and support levels internally consistent', () => {
  assert.equal(COMPATIBILITY_MATRIX.schemaVersion, 1);
  assert.match(COMPATIBILITY_MATRIX.verifiedOn, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(COMPATIBILITY_MATRIX.defaults, DEFAULT_VERSION_CONFIG);

  assert.equal(getJavaRelease(DEFAULT_VERSION_CONFIG.java).support, 'default');
  assert.equal(getSpringBootRelease(DEFAULT_VERSION_CONFIG.springBoot).support, 'default');
  assert.equal(getAngularRelease(DEFAULT_VERSION_CONFIG.angular).support, 'default');

  assert.equal(COMPATIBILITY_MATRIX.keywords.latest.java, Math.max(...JAVA_VERSIONS));
  assert.equal(
    COMPATIBILITY_MATRIX.keywords.latest.springBoot,
    SPRING_BOOT_LINES[SPRING_BOOT_LINES.length - 1],
  );
  assert.equal(COMPATIBILITY_MATRIX.keywords.latest.angular, Math.max(...ANGULAR_VERSIONS));
  assert.deepEqual(resolveVersions(), DEFAULT_VERSION_CONFIG);
  assert.equal(formatVersions(DEFAULT_VERSION_CONFIG), 'Java 21 + Spring Boot 4.1 + Angular 22');

  for (const release of [
    ...COMPATIBILITY_MATRIX.java,
    ...COMPATIBILITY_MATRIX.springBoot,
    ...COMPATIBILITY_MATRIX.angular,
  ]) {
    assert.ok(['default', 'supported', 'legacy'].includes(release.support));
  }
});

test('keeps the version testing documentation aligned with the matrix', async () => {
  const document = await readFile(new URL('../docs/version-testing.md', import.meta.url), 'utf8');
  const supportedRows = new Map(
    [...document.matchAll(/^\| *(Java|Spring Boot|Angular) *\| *([^|]+?) *\|$/gm)].map((match) => [
      match[1],
      match[2].split(',').map((value) => value.trim()),
    ]),
  );

  assert.deepEqual(
    supportedRows.get('Java'),
    JAVA_VERSIONS.map(String),
    'documented Java versions',
  );
  assert.deepEqual(
    supportedRows.get('Spring Boot'),
    [...SPRING_BOOT_LINES],
    'documented Spring Boot lines',
  );
  assert.deepEqual(
    supportedRows.get('Angular'),
    ANGULAR_VERSIONS.map(String),
    'documented Angular majors',
  );

  // The documentation must keep explaining why the originally requested
  // Spring Boot 3.4 + Angular 19 combination is not a snapshot case.
  assert.match(document, /Spring Boot 3\.4 and Angular 19 are intentionally not supported/);
});

function joinAlternatives(values) {
  if (values.length <= 1) return values.join('');
  return `${values.slice(0, -1).join(', ')} or ${values[values.length - 1]}`;
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
