import test from 'node:test';
import {
  allSupportedCombinations,
  assertGeneratedProject,
  createVersionedProject,
  versionKey,
} from './helpers/version-matrix.js';

test('generates a structurally valid project for every supported backend and Angular combination', async (t) => {
  for (const versions of allSupportedCombinations()) {
    await t.test(versionKey(versions), async () => {
      const project = await createVersionedProject({
        versions,
        options: { buildTool: 'maven' },
      });
      try {
        await assertGeneratedProject(project);
      } finally {
        await project.cleanup();
      }
    });
  }
});

test('generates valid Gradle projects across Java and Spring Boot lines', async (t) => {
  const cases = [
    { java: 17, springBoot: '3.5', angular: 20 },
    { java: 21, springBoot: '4.1', angular: 22 },
    { java: 25, springBoot: '4.0', angular: 21 },
  ];

  for (const versions of cases) {
    await t.test(versionKey(versions), async () => {
      const project = await createVersionedProject({
        versions,
        options: { buildTool: 'gradle' },
      });
      try {
        await assertGeneratedProject(project);
      } finally {
        await project.cleanup();
      }
    });
  }
});
