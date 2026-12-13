# Version matrix testing

The supported toolchains live in `src/core/versions.ts` and are approved in
[version-support-design.md](version-support-design.md). This document describes how that matrix
is verified.

## Supported combinations

The matrix currently contains:

| Runtime     | Supported values |
| ----------- | ---------------- |
| Java        | 17, 21, 25       |
| Spring Boot | 3.5, 4.0, 4.1    |
| Angular     | 20, 21, 22       |

Spring Boot 3.4 and Angular 19 are intentionally not supported: both are outside their upstream
support windows. The closest supported equivalent of the requested
`Java 21 + Spring Boot 3.4 + Angular 19` combination is
`Java 21 + Spring Boot 3.5 + Angular 20`, which is covered by a golden test.

## Test layers

| Layer                    | Location                                  | Coverage                                                                                                                       |
| ------------------------ | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Matrix and resolver unit | `tests/versions.test.js`                  | Defaults, keywords, resolver behavior, matrix metadata                                                                         |
| Matrix contract unit     | `tests/compatibility-matrix.test.js`      | Every supported and unsupported Java × Spring Boot pair, all 18 product combinations, validation aggregation, release metadata |
| Structural generation    | `tests/version-matrix-generation.test.js` | One generated project per backend row × Angular major, plus representative Gradle projects                                     |
| Golden files             | `tests/version-snapshot.test.js`          | Curated files from four high-value toolchains                                                                                  |
| Full build and runtime   | `tests/e2e.test.js`                       | Default toolchain only; Maven tests, application startup, HTTP health                                                          |

The structural and golden tests do not run Maven, Gradle, or npm. They catch the failure mode that
matters for matrix regressions: a project that references the wrong version, selects the wrong
starter or test runner, or is missing a file. The full build remains limited to the default
toolchain so CI stays within its time budget.

### Golden combinations

| Case                                   | Why it is covered                                             |
| -------------------------------------- | ------------------------------------------------------------- |
| Java 21 + Spring Boot 3.5 + Angular 20 | Closest supported legacy/requested combination; Gradle; Karma |
| Java 17 + Spring Boot 3.5 + Angular 20 | Oldest supported toolchain; records instead of sealed types   |
| Java 21 + Spring Boot 4.1 + Angular 22 | Default toolchain and most common new-project output          |
| Java 25 + Spring Boot 4.0 + Angular 21 | Newer mixed toolchain; module imports; Vitest                 |

Each golden case captures these files:

- `.cleanstack/project.json`
- The backend `pom.xml` or `build.gradle.kts`
- `Dockerfile`
- `application.yml`
- `domain/Greeting.java`
- Frontend `package.json`, `angular.json`, and `tsconfig.spec.json`
- `src/app/app.config.ts` and `src/app/app.routes.ts`
- The complete generated file tree as `project-files.txt`

Golden fixtures live under `tests/fixtures/version-golden/<case>/`. They are excluded from
Prettier, ESLint, and generated-file checks because they are generator output, not source.

## Running the checks

```sh
npm run test:versions   # build, then run all version-specific tests
npm test                # build, then run the complete test suite
npm run verify:versions # generate and structurally verify all 18 combinations
```

The verification script is also available directly:

```sh
node scripts/verify-version-matrix.mjs --quick
node scripts/verify-version-matrix.mjs --build-tool gradle
node scripts/verify-version-matrix.mjs --java 25 --spring-boot 4.0 --angular 21 --keep
```

Useful flags:

| Flag                                   | Effect                                                         |
| -------------------------------------- | -------------------------------------------------------------- |
| `--all`                                | Verify every supported backend × Angular combination (default) |
| `--quick`                              | Verify only the default, latest, and lts profiles              |
| `--build-tool <tool>`                  | Generate Maven or Gradle projects                              |
| `--java`, `--spring-boot`, `--angular` | Verify one explicit combination; omitted values use defaults   |
| `--no-docker`                          | Skip Docker files and image assertions                         |
| `--keep`                               | Keep generated projects and print their temporary paths        |

The script exits with a non-zero status if any project fails verification.

## Updating golden files

Golden changes are deliberate review items. Generate them only after a template or version change
is understood:

```sh
UPDATE_VERSION_SNAPSHOTS=1 npm run build
UPDATE_VERSION_SNAPSHOTS=1 node --test tests/version-snapshot.test.js
```

On Windows PowerShell:

```powershell
$env:UPDATE_VERSION_SNAPSHOTS='1'; npm run build
$env:UPDATE_VERSION_SNAPSHOTS='1'; node --test tests/version-snapshot.test.js
```

Then inspect `git diff tests/fixtures/version-golden`. If the diff contains only the intended
version/template changes, keep it. If it contains unrelated churn, fix the generator instead of
updating the snapshots.

## Adding a supported version

1. Add the release metadata to `COMPATIBILITY_MATRIX` and the supported-value constant.
2. Update the defaults or keyword profiles only if the product decision says so.
3. Add template overlays or conditionals only where output genuinely differs.
4. Extend the matrix unit tests if the new row changes compatibility rules.
5. Add the combination to the structural matrix automatically (it derives from the matrix).
6. Add or replace a golden case when the version introduces a new permanent output shape.
7. Re-run `npm run test:versions`, `npm run verify:versions`, and `npm run test:e2e`.

The structural test derives from the matrix, so a new backend row or Angular major is picked up
without editing the test. Golden cases remain intentionally curated and should be reviewed each
time the matrix changes.
