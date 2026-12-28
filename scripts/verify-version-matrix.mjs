#!/usr/bin/env node
import { formatVersions, resolveVersions } from '../dist/core/versions.js';
import {
  allSupportedCombinations,
  assertGeneratedProject,
  createVersionedProject,
  keywordProfileCombinations,
} from '../tests/helpers/version-matrix.js';

const USAGE = `Usage: node scripts/verify-version-matrix.mjs [options]

Generate throwaway projects for the supported toolchain matrix and assert
their structure, build files, runtime configuration, and frontend metadata.

Options:
  --all                         Verify all supported backend × Angular combinations (default).
  --quick                       Verify the default, latest, and lts profiles only.
  --build-tool <maven|gradle>   Build tool for generated projects (default: maven).
  --java <version>              Verify one combination; value may be 17, 21, 25, latest, or lts.
  --spring-boot <line>          Spring Boot line; value may be 3.5, 4.0, 4.1, latest, or lts.
  --angular <major>             Angular major; value may be 20, 21, 22, latest, or lts.
  --no-docker                   Do not generate Docker files.
  --keep                        Keep generated projects (the path is printed).
  -h, --help                    Show this help.

The approved matrix intentionally excludes Spring Boot 3.4 and Angular 19,
which are outside their upstream support windows. Run this after npm run build,
or use "npm run verify:versions", which builds first.`;

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options.help) {
    console.log(USAGE);
    return;
  }

  const combinations = selectCombinations(options);
  console.log(
    `Verifying ${combinations.length} combination${combinations.length === 1 ? '' : 's'} ` +
      `with ${options.buildTool}${options.docker ? ' and Docker' : ''}...`,
  );

  const failures = [];
  const keptProjects = [];

  for (const combination of combinations) {
    let project;
    try {
      project = await createVersionedProject({
        versions: combination.versions,
        options: {
          buildTool: options.buildTool,
          docker: options.docker,
        },
      });
      await assertGeneratedProject(project);
      if (options.keep) keptProjects.push(project.root);
      console.log(`  ok    ${combination.label}`);
    } catch (error) {
      failures.push({ label: combination.label, error });
      console.log(`  FAIL  ${combination.label}`);
    } finally {
      if (project !== undefined && !options.keep) {
        await project.cleanup();
      }
    }
  }

  if (failures.length > 0) {
    for (const failure of failures) {
      console.error(`\n${failure.label}`);
      console.error(failure.error?.stack ?? String(failure.error));
    }
    console.error(
      `\n${failures.length} of ${combinations.length} combination` +
        `${failures.length === 1 ? '' : 's'} failed verification.`,
    );
    process.exitCode = 1;
    return;
  }

  console.log(
    `\nVerified ${combinations.length} combination${combinations.length === 1 ? '' : 's'}.`,
  );
  if (options.keep && keptProjects.length > 0) {
    console.log('Generated projects:');
    for (const projectRoot of keptProjects) console.log(`  ${projectRoot}`);
  }
}

function selectCombinations(options) {
  if (options.versions !== undefined) {
    const resolved = resolveVersions(options.versions);
    return [{ label: formatVersions(resolved), versions: resolved }];
  }

  if (options.quick) {
    return keywordProfileCombinations().map((profile) => ({
      label: `${profile.name} (${formatVersions(profile.versions)})`,
      versions: profile.versions,
    }));
  }

  return allSupportedCombinations().map((versions) => ({
    label: formatVersions(versions),
    versions,
  }));
}

function parseArguments(argv) {
  const options = {
    buildTool: 'maven',
    docker: true,
    help: false,
    keep: false,
    quick: false,
    versions: undefined,
  };
  const requested = {};
  let explicit = false;

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    switch (argument) {
      case '--all':
        break;
      case '--quick':
        options.quick = true;
        break;
      case '--keep':
        options.keep = true;
        break;
      case '--no-docker':
        options.docker = false;
        break;
      case '--help':
      case '-h':
        options.help = true;
        break;
      case '--build-tool':
        options.buildTool = requireValue(argv, ++index, '--build-tool');
        if (options.buildTool !== 'maven' && options.buildTool !== 'gradle') {
          throw new Error(`Unsupported build tool "${options.buildTool}". Use maven or gradle.`);
        }
        break;
      case '--java':
        requested.java = numericOrKeyword(requireValue(argv, ++index, '--java'));
        explicit = true;
        break;
      case '--spring-boot':
        requested.springBoot = requireValue(argv, ++index, '--spring-boot');
        explicit = true;
        break;
      case '--angular':
        requested.angular = numericOrKeyword(requireValue(argv, ++index, '--angular'));
        explicit = true;
        break;
      default:
        throw new Error(`Unknown option "${argument}".`);
    }
  }

  if (explicit) options.versions = requested;
  if (explicit && options.quick) {
    throw new Error(
      'Use either --quick or explicit --java/--spring-boot/--angular values, not both.',
    );
  }
  return options;
}

function requireValue(argv, index, flag) {
  const value = argv[index];
  if (value === undefined || value.startsWith('-')) {
    throw new Error(`${flag} requires a value.`);
  }
  return value;
}

function numericOrKeyword(value) {
  return /^\d+$/.test(value) ? Number(value) : value;
}

main().catch((error) => {
  console.error(error?.message ?? String(error));
  console.error(`\n${USAGE}`);
  process.exitCode = 1;
});
