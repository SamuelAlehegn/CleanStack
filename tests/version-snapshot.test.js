import test from 'node:test';
import { formatVersions } from '../dist/core/versions.js';
import {
  assertGeneratedProject,
  assertProjectSnapshot,
  captureProjectSnapshot,
  createVersionedProject,
} from './helpers/version-matrix.js';

/**
 * The approved compatibility matrix excludes Spring Boot 3.4 and Angular 19
 * because both are outside their upstream support windows. Java 21 + Spring
 * Boot 3.5 + Angular 20 is the closest supported equivalent of the requested
 * Java 21 + Spring Boot 3.4 + Angular 19 combination, so it is covered first.
 */
const snapshotCases = [
  {
    name: 'java-21-spring-boot-3.5-angular-20',
    versions: { java: 21, springBoot: '3.5', angular: 20 },
    options: { buildTool: 'gradle' },
  },
  {
    name: 'java-17-spring-boot-3.5-angular-20',
    versions: { java: 17, springBoot: '3.5', angular: 20 },
    options: { buildTool: 'maven' },
  },
  {
    name: 'java-21-spring-boot-4.1-angular-22',
    versions: { java: 21, springBoot: '4.1', angular: 22 },
    options: { buildTool: 'maven' },
  },
  {
    name: 'java-25-spring-boot-4.0-angular-21',
    versions: { java: 25, springBoot: '4.0', angular: 21 },
    options: { buildTool: 'gradle' },
  },
];

for (const snapshotCase of snapshotCases) {
  test(`golden files: ${formatVersions(snapshotCase.versions)}`, async () => {
    const project = await createVersionedProject({
      versions: snapshotCase.versions,
      options: { docker: true, ...snapshotCase.options },
    });

    try {
      await assertGeneratedProject(project);
      const snapshot = await captureProjectSnapshot(project, snapshotPaths(project));
      await assertProjectSnapshot(snapshotCase.name, snapshot);
    } finally {
      await project.cleanup();
    }
  });
}

function snapshotPaths(project) {
  const packagePath = project.packageName.replaceAll('.', '/');
  const buildFile = project.options.buildTool === 'maven' ? 'pom.xml' : 'build.gradle.kts';

  return [
    '.cleanstack/project.json',
    `${project.backendName}/${buildFile}`,
    `${project.backendName}/Dockerfile`,
    `${project.backendName}/src/main/java/${packagePath}/domain/Greeting.java`,
    `${project.backendName}/src/main/resources/application.yml`,
    `${project.frontendName}/angular.json`,
    `${project.frontendName}/package.json`,
    `${project.frontendName}/src/app/app.config.ts`,
    `${project.frontendName}/src/app/app.routes.ts`,
    `${project.frontendName}/tsconfig.spec.json`,
  ];
}
