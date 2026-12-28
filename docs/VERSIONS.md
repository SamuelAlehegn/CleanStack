# Supported versions

CleanStack generates projects for a defined range of Java, Spring Boot, and
Angular versions. The matrix is small and intentionally curated: every supported
combination is validated before generation and has a clear support level.

The source of truth is `src/core/versions.ts`. This page is the user-facing
reference; when the matrix changes, update both.

## Supported combinations

### Java and Spring Boot

Not every Java version works with every Spring Boot line. Choose a supported
pair from this table:

| Java | Spring Boot 3.5 | Spring Boot 4.0 | Spring Boot 4.1 |
| ---- | --------------- | --------------- | --------------- |
| 17   | legacy          | —               | —               |
| 21   | legacy          | supported       | **default**     |
| 25   | —               | supported       | supported       |

- **Java 17** is only available with Spring Boot 3.5.
- **Java 25** requires Spring Boot 4.0 or 4.1.
- **Java 21** works with every supported Spring Boot line and is the default.
- Attempting an unsupported pair fails validation before any files are written.

### Angular

Angular is independent of the Java and Spring Boot choice: every backend row
above supports every Angular major below. The full product matrix is therefore
six backend combinations × three Angular majors = 18 supported combinations.

| Angular | Support   | Generated package range | Node.js engines                        | TypeScript | Unit tests      | Zoneless mode   |
| ------- | --------- | ----------------------- | -------------------------------------- | ---------- | --------------- | --------------- |
| 20      | legacy    | `^20.3.0`               | `^20.19.0 \|\| ^22.12.0 \|\| >=24.0.0` | `~5.9.2`   | Karma + Jasmine | manual provider |
| 21      | supported | `^21.2.0`               | `^20.19.0 \|\| ^22.12.0 \|\| >=24.0.0` | `~5.9.2`   | Vitest + jsdom  | default         |
| 22      | default   | `^22.2.0`               | `^22.22.3 \|\| ^24.15.0 \|\| ^26.0.0`  | `~6.0.2`   | Vitest + jsdom  | default         |

The generated `package.json` records the exact Angular range and Node.js engine
range for the selected major. `cleanstack doctor` checks the local Node.js
version against that stored range.

### Pinned toolchain details

CleanStack selects Spring Boot by minor line and Angular by major, while pinning
an exact tested patch or minor range in generated files. Arbitrary patch versions
are not selectable.

| Spring Boot line | Support   | Pinned patch | springdoc-openapi | Java support |
| ---------------- | --------- | ------------ | ----------------- | ------------ |
| 3.5              | legacy    | 3.5.6        | 2.8.13            | 17, 21       |
| 4.0              | supported | 4.0.6        | 3.0.3             | 21, 25       |
| 4.1              | default   | 4.1.2        | 3.2.0             | 21, 25       |

| Java | Support   | Maven compiler plugin | Gradle | Language features used by generated code                                                    |
| ---- | --------- | --------------------- | ------ | ------------------------------------------------------------------------------------------- |
| 17   | legacy    | 3.13.0                | 8.14.3 | Records, sealed types, switch expressions, text blocks                                      |
| 21   | default   | 3.13.0                | 8.14.3 | Java 17 features plus pattern matching for `switch`, record patterns, virtual threads       |
| 25   | supported | 3.14.1                | 9.1.0  | Java 21 features plus module imports, unnamed patterns, scoped values, compact source files |

Related generated differences:

- Virtual threads are enabled in `application.yml` for Java 21 and 25, and
  omitted for Java 17.
- Spring Boot 3.5 uses `spring-boot-starter-web`, `flyway-core`, and
  `liquibase-core`; Spring Boot 4.x uses `spring-boot-starter-webmvc`,
  `spring-boot-starter-flyway`, and `spring-boot-starter-liquibase`.
- Angular 20 uses Karma with a `provideZonelessChangeDetection()` provider;
  Angular 21 and 22 use Vitest with jsdom and default zoneless change detection.

## Choosing versions

### Defaults

When no version is supplied, CleanStack uses:

| Runtime     | Default |
| ----------- | ------- |
| Java        | 21      |
| Spring Boot | 4.1     |
| Angular     | 22      |

The default targets the current recommended stack for new projects. It is the
same toolchain used by `cleanstack new demo --yes`.

### Command-line flags

Pass `--java`, `--spring-boot`, and `--angular` to `cleanstack new`:

```sh
# Explicit selection
cleanstack new shop --java 21 --spring-boot 4.1 --angular 22

# Legacy migration target
cleanstack new shop --java 21 --spring-boot 3.5 --angular 20

# Newest supported stack
cleanstack new shop --java latest --spring-boot latest --angular latest
```

Accepted values:

| Flag            | Explicit values     | Keywords        |
| --------------- | ------------------- | --------------- |
| `--java`        | `17`, `21`, `25`    | `latest`, `lts` |
| `--spring-boot` | `3.5`, `4.0`, `4.1` | `latest`, `lts` |
| `--angular`     | `20`, `21`, `22`    | `latest`, `lts` |

Flags can be mixed with keywords, for example
`--java latest --angular 21`. Each dimension is resolved first, then the
combination is validated. Spring Boot 3.4 and Angular 19 are not accepted
because they are outside their upstream support windows.

### Keywords and profiles

`latest` and `lts` are offline aliases for concrete rows in the matrix. They do
not query the network and only change with a CleanStack release.

| Keyword  | Java | Spring Boot | Angular | Meaning                                                |
| -------- | ---- | ----------- | ------- | ------------------------------------------------------ |
| `latest` | 25   | 4.1         | 22      | Newest supported entry in each dimension               |
| `lts`    | 21   | 4.0         | 21      | Conservative previous supported line in each dimension |

Only Java has a formal upstream LTS designation. For Spring Boot and Angular,
`lts` is a CleanStack profile name meaning "the previous supported line"; it is
not an upstream support promise. Prefer explicit values when you need a
specific policy.

### Configuration file

Add a `versions` block to `cleanstack.config.*` or `.cleanstackrc*`. Every key
is optional; omitted keys inherit their own dimension's default:

```yaml
# .cleanstackrc.yml
name: shop
versions:
  java: 21
  springBoot: '4.1'
  angular: 22
```

Values may be numbers, strings, or keywords:

```yaml
versions:
  java: lts
  springBoot: latest
  angular: 22
```

For example, `versions: { java: lts }` selects Java 21 while Spring Boot and
Angular keep their defaults (`4.1` and `22`). Unknown keys are rejected by the
strict configuration schema.

### Environment variables

The same selections can be supplied through the environment:

| Variable                 | Example values                       |
| ------------------------ | ------------------------------------ |
| `CLEANSTACK_JAVA`        | `17`, `21`, `25`, `latest`, `lts`    |
| `CLEANSTACK_SPRING_BOOT` | `3.5`, `4.0`, `4.1`, `latest`, `lts` |
| `CLEANSTACK_ANGULAR`     | `20`, `21`, `22`, `latest`, `lts`    |

```sh
CLEANSTACK_JAVA=25 CLEANSTACK_SPRING_BOOT=4.1 CLEANSTACK_ANGULAR=22 cleanstack new shop
```

### Precedence and interactive prompts

For `cleanstack new`, the resolution order is:

```text
CLI flags  >  CLEANSTACK_* environment variables  >  configuration file  >  defaults
```

Interactive creation prompts for Java, Spring Boot, and Angular only for
dimensions that are still missing. It filters Spring Boot and Java choices so
an incompatible pair is never offered, and labels the recommended default. Pass
`--yes` to accept defaults without prompting.

### Validation and stored versions

CleanStack validates the resolved toolchain once before generation:

- Unsupported Java, Spring Boot, or Angular values are rejected.
- Unsupported Java + Spring Boot pairs are rejected with suggestions.
- Invalid choices fail before the project directory is created; CleanStack never
  silently adjusts a version.

Example error for `--java 17 --spring-boot 4.1`:

```text
Unsupported toolchain: Java 17 + Spring Boot 4.1 + Angular 22.

Spring Boot 4.1 does not support Java 17. Supported Java versions for Spring Boot 4.1: 21, 25.
```

The command also suggests compatible alternatives, such as changing Java to 21
or Spring Boot to 3.5.

`cleanstack new` writes the resolved, concrete versions to
`.cleanstack/project.json`:

```json
{
  "config": {
    "versions": {
      "java": 21,
      "springBoot": "4.1",
      "angular": 22
    }
  }
}
```

`cleanstack entity` and `cleanstack regenerate` read versions from this stored
metadata. They do not accept version flags and never re-resolve keywords. A
project created before version support has no `versions` block; its metadata is
treated as the original baseline, Java 21 + Spring Boot 4.1 + Angular 22.

## Recommendations for new projects

| Scenario                              | Java | Spring Boot | Angular | How to select                                         |
| ------------------------------------- | ---- | ----------- | ------- | ----------------------------------------------------- |
| Recommended default for new projects  | 21   | 4.1         | 22      | Omit flags, or select `21 / 4.1 / 22`                 |
| Newest supported runtime              | 25   | 4.1         | 22      | `--java latest --spring-boot latest --angular latest` |
| Conservative previous supported lines | 21   | 4.0         | 21      | `--java lts --spring-boot lts --angular lts`          |
| Existing Spring Boot 3.x migration    | 21   | 3.5         | 20      | `21 / 3.5 / 20` (legacy line)                         |
| Must remain on Java 17                | 17   | 3.5         | 20      | `17 / 3.5 / 20` (oldest legacy option)                |

Guidance:

- Use **Java 21 + Spring Boot 4.1 + Angular 22** for most new projects. It is
  the tested default and the version used by the generator's end-to-end test.
- Choose **Java 25** only when your runtime, CI, and deployment environment
  already supports JDK 25. Pair it with Spring Boot 4.0 or 4.1.
- Choose **Spring Boot 4.0 + Angular 21** when you need the previous supported
  line for a conservative rollout, not because you expect newer lines to be
  unavailable.
- Treat **Spring Boot 3.5** and **Angular 20** as legacy migration lines for
  existing applications. Do not start a new greenfield project on them without
  a compatibility requirement.
- Spring Boot 3.4, Angular 19, and older lines are not supported. Keep the
  closest supported line instead of requesting an unmaintained dependency tree.

## Updating the compatibility matrix

The matrix lives in one module, `src/core/versions.ts`. Changing it is a
deliberate generator release, not something resolved at runtime.

### 1. Confirm upstream support and choose a status

Check the upstream support windows for the Java, Spring Boot, and Angular
releases you are adding or retiring. Decide each row's status:

- `default`: the recommended choice for new projects.
- `supported`: a supported, non-default choice.
- `legacy`: kept for migrations; avoid recommending it for new projects.

Update `COMPATIBILITY_MATRIX.verifiedOn` to the date you verified the support
data. Keep at least one valid default per dimension.

### 2. Update the matrix data

In `src/core/versions.ts`:

1. Update the accepted values: `JAVA_VERSIONS`, `SPRING_BOOT_LINES`, and
   `ANGULAR_VERSIONS`.
2. Update `JAVA_RELEASES` for a new JDK: `release`, `build`
   (`mavenCompilerPlugin`, Gradle version), and `features` flags used by
   templates.
3. Update `COMPATIBILITY_MATRIX.springBoot`: line, pinned `version`,
   `springdocVersion`, supported `java` list, and `support` level.
4. Update `COMPATIBILITY_MATRIX.angular`: major, generated `version` range,
   Node `node` engine range, `typescript`, `testRunner`, `zoneless`,
   `testTooling`, and `support` level.
5. Update `COMPATIBILITY_MATRIX.defaults`, `keywords.latest`, and
   `keywords.lts` so aliases point to concrete supported rows.
6. Keep Spring Boot `java` lists and the resolver's compatibility rules in sync
   with the published table.

Do not hard-code Node.js, TypeScript, or dependency ranges in templates; read
them through `toolchain.*` so generated files, `package.json`, and
`cleanstack doctor` cannot drift apart.

### 3. Add templates only where output actually differs

Prefer interpolation of resolved `toolchain.*` values first. Use a short
`{{#if}}` for local differences. Use versioned overlays only when structure or
imports genuinely diverge:

```text
templates/spring-boot/versions/spring-boot-<line>/...
templates/spring-boot/versions/java-<major>/...
templates/angular/versions/angular-<major>/...
templates/partials/versions/<tag>/...
```

Overlay resolution order is runtime tag before language tag, then the shared
template, with the normal project → user → built-in override chain. Manifest
entries that exist only for some versions use a dotted condition such as
`"when": { "versions.springBoot": ["3.5"] }`. Never fork an entire template
pack. See [Version-specific templates](TEMPLATES.md#version-specific-templates)
for the decision rules.

### 4. Update CLI text, tests, and documentation

- Update `NEW_USAGE` and interactive prompt labels/descriptions in
  `src/cli/new.ts` when accepted values or support levels change.
- Update `tests/versions.test.js` where it asserts the matrix values, pinned
  releases, default, and keyword profiles. Update configuration and template
  tests for any new validation rule or overlay.
- Add a test case for a new Java × Spring Boot compatibility pair and for the
  new default/keyword combination.
- Update [Supported versions](VERSIONS.md) (this page) and the README's
  Supported Versions section.
- Add a changeset and run:

```sh
npm run build
npm test
npm run test:e2e
npm run lint
```

Retire a line by removing it from the accepted lists, overlays, and keyword
targets only when the migration path is documented and the default remains
valid. Keep legacy migration lines documented until you intentionally remove
them.

## Migrating an existing project to newer versions

Use the helper command for supported migrations:

```sh
cleanstack upgrade --java 21 --spring-boot 4.1 --angular 22 --dry-run
cleanstack upgrade --java 21 --spring-boot 4.1 --angular 22
```

`upgrade` reads the current toolchain from `.cleanstack/project.json` (falling
back to configuration or inference), validates the requested target toolchain,
and prints a summary with warnings about breaking changes. It then updates the
stored versions, regenerates the project and known entities while merging
protected regions, and keeps existing Flyway/Liquibase migration numbers. Plain
files that still exactly match their previously generated content are refreshed;
files with manual edits outside protected regions are preserved and reported.
A project-local `cleanstack.config.*` file with a `versions` block is updated
when it is safe to do so. Use `--dry-run` to preview the changes.

`--java`, `--spring-boot`, and `--angular` are optional; omitted values keep
their current version. `latest` and `lts` keywords are accepted and resolved to
concrete versions before files are written.

### Manual alternative

A generated project stores concrete versions in `.cleanstack/project.json`, and
`cleanstack regenerate` uses those stored values. To move an existing project
manually, update the metadata deliberately and review the regenerated output.

### Safe migration workflow

1. **Start from a clean, committed branch.** Keep the migration reviewable and
   easy to revert.
2. **Update the stored versions** in `.cleanstack/project.json` under
   `config.versions`:

   ```json
   "versions": {
     "java": 21,
     "springBoot": "4.1",
     "angular": 22
   }
   ```

   If a nearby configuration file also contains `versions`, update it to match
   so future `new` projects and the stored project agree.

3. **Preview regeneration:**

   ```sh
   cleanstack regenerate --all --dry-run
   ```

   Existing Flyway/Liquibase migrations keep their numbers. Files that contain
   CleanStack protected regions are merged so hand-written code inside those
   regions survives.

4. **Regenerate and review:**

   ```sh
   cleanstack regenerate --all
   ```

   Files without protected regions are intentionally preserved during normal
   regeneration (the report says `preserved`). Update those files manually, or
   delete a generated file after committing and rerun `cleanstack regenerate --all`
   so it is recreated from the new template. Do not use `--force` on a project
   with hand-written code unless you have a backup: `--force` replaces entire
   files, including protected regions.

5. **Apply any dependency or runtime steps** for the dimensions you changed,
   then run the checks below.

### Upgrade notes by dimension

| Change                       | What to review and update                                                                                                                                                                                                                                                    |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Java 17 → 21 (keep Boot 3.5) | Install JDK 21, update `JAVA_HOME`/CI. Generated code now uses Java 21 language features such as sealed types, pattern matching for `switch`, and virtual threads. Java 21 on Boot 3.5 remains a legacy line.                                                                |
| Java → 25 (Boot 4.0 or 4.1)  | Requires Spring Boot 4.x. Install JDK 25, update CI and Docker base images (the generated Dockerfile uses the selected Java image). Generated build tooling switches to Maven compiler plugin 3.14.1 / Gradle 9.1.0 and Java 25 code uses module imports.                    |
| Spring Boot 3.5 → 4.0 or 4.1 | Requires Java 21 or 25. Update generated build files: Boot 4 uses `spring-boot-starter-webmvc`, the Spring Boot Flyway/Liquibase starters, and newer springdoc 3.x versions. Regenerate to pick up template changes and review the generated `application.yml` differences.  |
| Spring Boot 4.0 → 4.1        | No Java change required. Update pinned Spring Boot and springdoc versions in build files and review regenerated output.                                                                                                                                                      |
| Angular 20 → 21              | Update Node.js to a supported release for the new major, regenerate frontend configuration metadata, and reinstall dependencies. The test runner changes from Karma/Jasmine to Vitest/jsdom, and zoneless change detection becomes the default (remove the manual provider). |
| Angular 21 → 22              | Update Node.js to a range accepted by Angular 22, regenerate `package.json`/`angular.json`/`tsconfig.spec.json`, and reinstall dependencies. Expect TypeScript 6.0 and newer Vitest/jsdom versions.                                                                          |

General rules:

- Move in supported steps. For example, Java 17 + Spring Boot 3.5 can move to
  Java 21 + Spring Boot 4.1, or move Spring Boot and Java together; Java 25
  cannot stay on Spring Boot 3.5.
- Existing entity and project migrations are append-only. Never rewrite applied
  Flyway or Liquibase migrations; generate new update migrations instead.
- Your custom code inside protected regions is preserved during regeneration.
  Custom code outside protected regions in files without markers must be merged
  by hand.
- After migrating, install/refresh dependencies for the selected toolchain and
  run the project's tests. For a generated project, `cleanstack doctor` should
  report Java and Node.js compatible with the stored versions; run backend
  `./mvnw test` or `./gradlew test` and frontend `npm install && npm test`.
