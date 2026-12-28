# Changelog

## 0.2.0

### Minor Changes

- d2ea279: Generate Java 17/21/25-aware build files and language-level output.
  
  Maven and Gradle builds now pin the compiler `release`, encoding, parameter
  names, and JDK-compatible compiler tooling. Java 21+ output uses a sealed
  greeting hierarchy with a pattern switch and enables virtual threads, while
  Java 25 adds a module import and updates Docker images to the selected JDK.
- 90e8516: Generate entity code with the project's selected Java, Spring Boot, and Angular
  versions.
  
  `cleanstack entity` and `cleanstack regenerate` now read the toolchain stored in
  `.cleanstack/project.json`, apply versioned templates and partials, and keep
  protected regions intact when the toolchain changes. Java 25 entity artifacts
  use the module import instead of repeating `java.base` imports.
- 7c174ba: Add `cleanstack upgrade` for changing a generated project's Java, Spring Boot,
  and Angular versions.
  
  The command detects current versions, previews the changes and breaking-change
  warnings, updates project metadata and project-local configuration, and
  regenerates affected files while preserving protected regions. Files that were
  not edited since their previous render can be refreshed without `--force`, while
  manual edits outside protected regions are preserved and reported. Use
  `--dry-run` to preview the upgrade without writing files.

### Patch Changes

- 733d94b: Retry transient Maven wrapper downloads.
  
  Generated `mvnw` and `mvnw.cmd` scripts now retry a failed Maven distribution
  download up to three times before reporting an error. Set
  `MVNW_DOWNLOAD_ATTEMPTS` to change the number of attempts. CI also caches the
  Maven wrapper distribution and local repository so reruns do not repeat the
  download.
- 3184ad1: Fix CleanStack Studio demo data to include the current migration and seed
  defaults.
  
  The bundled static demo now supplies `migrationTool`, `seed`, and `seedData`
  fields for its sample projects and entities, matching the current configuration
  schema.

## 0.1.1

### Patch Changes

- c006551: Update the installation instructions in the README and user guide to use the
  published npm package: `npm install -g cleanstack-generator`, or
  `npx cleanstack-generator` for a one-off run. The previous clone-and-link
  instructions were stale after the first public release.

## [0.1.0] - 2026-11-12

First public release.

### Added

- **Project generator.** `cleanstack new` creates a Spring Boot 4.1 / Java 21
  backend and an Angular 22 frontend from one command, with options for
  PostgreSQL, MySQL, or H2; JWT, session, OIDC (Keycloak/Auth0), or no
  authentication; Maven or Gradle; Flyway or Liquibase; Docker files; seed
  data; and Git initialization.
- **Entity generation.** `cleanstack entity` (also `generate entity` and
  `g e`) produces the JPA model, repository, service, controller, DTOs,
  mapper, migration, Angular model, HTTP service, and list/detail/form pages
  from a YAML descriptor or inline `--field` flags. Includes relations,
  validation, seed rows, and append-only update migrations. Server-owned
  fields such as timestamps stay under server control.
- **Safe regeneration.** Generated files carry protected regions with
  checksums; `cleanstack regenerate` merges template updates without
  overwriting hand-written code. Supports targeted or `--all` runs, dry runs,
  and explicit `--force`.
- **Template overrides.** Project- and user-level overrides replace individual
  templates or whole packs, with `cleanstack templates` commands to list, copy,
  diff, and reset them.
- **Configuration.** `.cleanstackrc.yml` team defaults and environment
  variables, inspectable and validated with `cleanstack config`.
- **OpenAPI integration.** `cleanstack openapi` generates a typed Angular
  client from a live backend or saved contract, optionally with Spring API
  interfaces.
- **CleanStack Studio.** A local web UI (`cleanstack ui`) over the same
  generator engine, with a project wizard, visual entity editor, previews, ZIP
  downloads, and a static mode.
- **Extensions.** A light extension API for community field types and frontend
  frameworks, discoverable with `cleanstack extensions`.
- **AI coding agent support.** Every project includes `AGENTS.md`, a workspace
  `ARCHITECTURE.md`, and a `.ai/` rules folder covering architecture, naming,
  protected regions, and the entity workflow.
- **Doctor.** `cleanstack doctor` checks Node.js, Java, build tools, Angular
  CLI, Git, disk space, configuration, and built-in template integrity.
- **Cross-platform support.** Consistent Windows, macOS, and Linux behavior:
  portable line endings, BOM acceptance, Windows path-safety checks,
  `cmd.exe`/`PATHEXT` command resolution, platform-specific shell hints, and a
  generated `.gitattributes`.
- **Documentation and tests.** User, architecture, template, entity,
  protected-region, OpenAPI, extension, and comparison documentation, plus
  unit and full-stack end-to-end tests on Java 21.

### Changed

- Angular templates use a page-first layout with lazy-loaded routes, standalone
  components, signals, and zoneless change detection.
- CLI commands are organized as Commander subcommands with global flags,
  consistent errors, and on-demand module loading for faster startup.
- Template compilation is cached per engine and manifest writes run in parallel
  with bounded concurrency while preserving deterministic output.
- Generated files are installed atomically, and per-file output is quiet by
  default.

### Fixed

- Accept UTF-8 BOMs in configuration, entity, and OpenAPI files.
- Reject unsafe entity relation ordering before generating code.
- Preserve protected regions and server-generated fields during regeneration.
- Normalize generated line endings and Windows script line endings.
- Harden doctor checks and make CLI paths, commands, and hints portable.

[0.1.0]: https://github.com/SamuelAlehegn/CleanStack/releases/tag/v0.1.0
