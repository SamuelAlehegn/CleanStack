import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildEntityModels } from '../dist/core/entity-model.js';
import { withSqlMetadata } from '../dist/core/sql-types.js';
import { buildToolchainContext, resolveVersions } from '../dist/core/versions.js';
import { TemplateEngine } from '../dist/templates/template-engine.js';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const templateRoot = path.join(repositoryRoot, 'templates', 'spring-boot');
const manifest = JSON.parse(await readFile(path.join(templateRoot, 'manifest.json'), 'utf8'));

function createContext(options, configuredEntities = []) {
  const database = options.database ?? 'postgresql';
  const versions = resolveVersions(options.versions);
  const entities = buildEntityModels(configuredEntities).map((entity, index) => ({
    ...withSqlMetadata(entity, database),
    migrationVersion: index + 2,
  }));
  return {
    project: {
      name: 'demo-shop',
      packageName: 'com.acme.shop',
      entities,
      versions,
      options: {
        backend: true,
        frontend: false,
        database: 'postgresql',
        auth: 'none',
        buildTool: 'maven',
        docker: false,
        migrationTool: 'flyway',
        seed: false,
        dryRun: false,
        outputDir: '.',
        ...options,
      },
    },
    versions,
    toolchain: buildToolchainContext(versions),
    entities,
  };
}

function destinationFor(entry) {
  return entry.destination
    .replaceAll('{{package}}', 'com/acme/shop')
    .replaceAll('{{ApplicationName}}', 'DemoShop');
}

function applies(entry, options) {
  return Object.entries(entry.when ?? {}).every(([key, expected]) =>
    Array.isArray(expected) ? expected.includes(options[key]) : options[key] === expected,
  );
}

async function renderProject(options) {
  const context = createContext(options, options.entities ?? []);
  const engine = new TemplateEngine({
    projectRoot: path.join(repositoryRoot, 'tests', '.render'),
    userTemplatesDir: path.join(repositoryRoot, 'tests', '.render', 'user'),
    builtInTemplatesDir: path.join(repositoryRoot, 'templates'),
    versions: context.versions,
  });

  const files = new Map();
  for (const entry of manifest.files) {
    if (entry.internal === true) continue;
    if (!applies(entry, context.project.options)) continue;
    const items = entry.forEach === 'entities' ? context.entities : [undefined];
    for (const entity of items) {
      const entryContext = entity ? { ...context, entity } : context;
      const destination = destinationFor(entry).replace(
        /{{entity\.([A-Za-z][A-Za-z0-9]*)}}/g,
        (_match, key) => String(entity?.[key] ?? ''),
      );
      files.set(destination, await engine.render(`spring-boot/${entry.template}`, entryContext));
    }
  }
  return files;
}

async function renderEntityMigration(options, entityConfig, template, extra = {}) {
  const context = createContext(options, [entityConfig]);
  const engine = new TemplateEngine({
    projectRoot: path.join(repositoryRoot, 'tests', '.render'),
    userTemplatesDir: path.join(repositoryRoot, 'tests', '.render', 'user'),
    builtInTemplatesDir: path.join(repositoryRoot, 'templates'),
    versions: context.versions,
  });
  return engine.render(`spring-boot/${template}`, {
    ...context,
    entity: context.entities[0],
    ...extra,
  });
}

test('renders a complete Maven, PostgreSQL, Docker project', async () => {
  const files = await renderProject({
    database: 'postgresql',
    buildTool: 'maven',
    docker: true,
  });

  assert.ok(files.has('pom.xml'));
  assert.ok(files.has('Dockerfile'));
  assert.ok(files.has('docker-compose.yml'));
  assert.ok(files.has('src/main/java/com/acme/shop/DemoShopApplication.java'));
  assert.ok(files.has('src/main/java/com/acme/shop/security/package-info.java'));
  assert.ok(files.has('src/main/java/com/acme/shop/config/ApplicationConfig.java'));
  assert.ok(files.has('src/main/java/com/acme/shop/controller/GreetingController.java'));
  assert.ok(files.has('src/main/java/com/acme/shop/service/GreetingService.java'));
  assert.equal(
    [...files.keys()].some((destination) =>
      /\/((application)|(infrastructure))\//.test(destination),
    ),
    false,
  );

  assert.match(files.get('pom.xml'), /<artifactId>spring-boot-starter-webmvc<\/artifactId>/);
  assert.match(files.get('pom.xml'), /<artifactId>postgresql<\/artifactId>/);
  assert.match(
    files.get('src/main/java/com/acme/shop/DemoShopApplication.java'),
    /package com\.acme\.shop;/,
  );
  assert.match(
    files.get('src/main/java/com/acme/shop/service/GreetingService.java'),
    /public GreetingService\(Clock clock\)/,
  );
  assert.match(files.get('README.md'), /src\/main\/java\/com\/acme\/shop\//);
  assert.match(files.get('README.md'), /curl "http:\/\/localhost:8080\/api\/greetings\?name=Ada"/);
  assert.match(files.get('docker-compose.yml'), /SPRING_DATASOURCE_URL/);

  for (const [destination, content] of files) {
    assert.doesNotMatch(
      content,
      /\{\{/,
      `${destination} contains an unresolved template expression`,
    );
  }
});

test('renders a Gradle and H2 project without Docker files', async () => {
  const files = await renderProject({
    database: 'h2',
    buildTool: 'gradle',
    docker: false,
  });

  assert.ok(files.has('build.gradle.kts'));
  assert.ok(files.has('settings.gradle.kts'));
  assert.equal(files.has('pom.xml'), false);
  assert.equal(files.has('Dockerfile'), false);
  assert.equal(files.has('docker-compose.yml'), false);

  assert.match(files.get('build.gradle.kts'), /spring-boot-starter-webmvc/);
  assert.match(files.get('build.gradle.kts'), /spring-boot-h2console/);
  assert.match(files.get('build.gradle.kts'), /runtimeOnly\("com\.h2database:h2"\)/);
  assert.doesNotMatch(files.get('build.gradle.kts'), /org\.postgresql:postgresql/);
  assert.match(files.get('README.md'), /gradle bootRun "--args=--spring\.profiles\.active=dev"/);
  assert.doesNotMatch(files.get('README.md'), /--args='/);
});

test('renders JWT, OIDC, Keycloak, and Auth0 resource-server configuration', async () => {
  for (const [auth, buildTool, issuerVariable] of [
    ['jwt', 'maven', 'JWT_ISSUER_URI'],
    ['oidc', 'maven', 'OIDC_ISSUER_URI'],
    ['keycloak', 'gradle', 'KEYCLOAK_ISSUER_URI'],
    ['auth0', 'gradle', 'AUTH0_ISSUER_URI'],
  ]) {
    const files = await renderProject({ auth, buildTool });
    const buildFile = buildTool === 'maven' ? files.get('pom.xml') : files.get('build.gradle.kts');
    const securityConfig = files.get('src/main/java/com/acme/shop/security/SecurityConfig.java');

    assert.ok(securityConfig);
    assert.match(buildFile, /spring-boot-starter-oauth2-resource-server/);
    assert.match(files.get('src/main/resources/application.yml'), new RegExp(issuerVariable));
    assert.match(securityConfig, /anyRequest\(\)\.authenticated\(\)/);
    assert.match(securityConfig, /actuator\/health/);
    assert.match(
      files.get('src/main/java/com/acme/shop/controller/AuthController.java'),
      /@RequestMapping\("\/api\/auth"\)/,
    );
  }
});

test('renders session login security without OAuth2 resource-server dependencies', async () => {
  const files = await renderProject({ auth: 'session', buildTool: 'maven' });
  const securityConfig = files.get('src/main/java/com/acme/shop/security/SecurityConfig.java');
  const authController = files.get('src/main/java/com/acme/shop/controller/AuthController.java');

  assert.match(files.get('pom.xml'), /spring-boot-starter-security/);
  assert.doesNotMatch(files.get('pom.xml'), /spring-boot-starter-oauth2-resource-server/);
  assert.match(securityConfig, /formLogin/);
  assert.match(securityConfig, /logoutUrl\("\/api\/auth\/logout"\)/);
  assert.match(securityConfig, /CookieCsrfTokenRepository/);
  assert.match(securityConfig, /setCookiePath\("\/"\)/);
  assert.match(securityConfig, /InMemoryUserDetailsManager/);
  assert.match(files.get('src/main/resources/application.yml'), /APP_SECURITY_USERNAME/);
  assert.match(files.get('src/main/resources/application.yml'), /servlet:[\s\S]*session:/);
  assert.match(authController, /@GetMapping\("\/csrf"\)/);
  assert.match(authController, /@GetMapping\("\/me"\)/);
});

test('omits security files and dependencies when authentication is disabled', async () => {
  const unauthenticated = await renderProject({ auth: 'none' });
  assert.equal(
    unauthenticated.has('src/main/java/com/acme/shop/security/SecurityConfig.java'),
    false,
  );
  assert.equal(
    unauthenticated.has('src/main/java/com/acme/shop/controller/AuthController.java'),
    false,
  );
  assert.doesNotMatch(unauthenticated.get('pom.xml'), /spring-boot-starter-oauth2-resource-server/);
  assert.doesNotMatch(unauthenticated.get('pom.xml'), /spring-boot-starter-security/);
});

test('publishes the OpenAPI contract with springdoc', async () => {
  const files = await renderProject({ auth: 'jwt' });

  assert.match(files.get('pom.xml'), /springdoc-openapi-starter-webmvc-ui/);
  assert.match(files.get('pom.xml'), /<springdoc.version>3\.2\.0<\/springdoc.version>/);
  assert.match(files.get('src/main/resources/application.yml'), /springdoc:/);
  assert.match(files.get('src/main/resources/application.yml'), /\/v3\/api-docs/);
  assert.match(
    files.get('src/main/java/com/acme/shop/config/OpenApiConfig.java'),
    /class OpenApiConfig/,
  );
  assert.match(
    files.get('src/main/java/com/acme/shop/security/SecurityConfig.java'),
    /\/v3\/api-docs\/\*\*/,
  );
  assert.match(files.get('README.md'), /cleanstack openapi/);
  assert.match(files.get('README.md'), /--contract-first/);

  const gradle = await renderProject({ buildTool: 'gradle' });
  assert.match(gradle.get('build.gradle.kts'), /springdoc-openapi-starter-webmvc-ui:3\.2\.0/);
});

test('renders Spring Boot 3.5 build and runtime differences', async () => {
  const files = await renderProject({
    database: 'h2',
    buildTool: 'maven',
    migrationTool: 'liquibase',
    versions: { java: 17, springBoot: '3.5', angular: 20 },
  });
  const pom = files.get('pom.xml');

  assert.match(pom, /<version>3\.5\.6<\/version>/);
  assert.match(pom, /<java\.version>17<\/java\.version>/);
  assert.match(pom, /<artifactId>spring-boot-starter-web<\/artifactId>/);
  assert.doesNotMatch(pom, /spring-boot-starter-webmvc/);
  assert.match(pom, /<artifactId>liquibase-core<\/artifactId>/);
  assert.doesNotMatch(pom, /spring-boot-starter-liquibase/);
  assert.match(pom, /<springdoc\.version>2\.8\.13<\/springdoc\.version>/);
  assert.doesNotMatch(pom, /spring-boot-h2console/);
  assert.match(files.get('src/main/resources/application.yml'), /health:[\s\S]*probes:/);
  assert.doesNotMatch(files.get('src/main/resources/application.yml'), /threads:/);

  const gradle = await renderProject({
    database: 'h2',
    buildTool: 'gradle',
    versions: { java: 17, springBoot: '3.5', angular: 20 },
  });
  assert.match(gradle.get('build.gradle.kts'), /spring-boot-starter-web"\)/);
  assert.doesNotMatch(gradle.get('build.gradle.kts'), /spring-boot-starter-webmvc/);
  assert.match(gradle.get('build.gradle.kts'), /org\.flywaydb:flyway-core/);
  assert.doesNotMatch(gradle.get('build.gradle.kts'), /spring-boot-starter-flyway/);
  assert.match(gradle.get('build.gradle.kts'), /springdoc-openapi-starter-webmvc-ui:2\.8\.13/);
  assert.doesNotMatch(gradle.get('build.gradle.kts'), /spring-boot-h2console/);
});

test('renders Spring Boot 4 build and runtime differences', async () => {
  for (const [springBoot, springdocVersion] of [
    ['4.0', '3.0.3'],
    ['4.1', '3.2.0'],
  ]) {
    const files = await renderProject({
      database: 'h2',
      buildTool: 'maven',
      migrationTool: 'liquibase',
      versions: { java: 21, springBoot, angular: 22 },
    });
    const pom = files.get('pom.xml');

    assert.match(pom, /<artifactId>spring-boot-starter-webmvc<\/artifactId>/);
    assert.doesNotMatch(pom, /<artifactId>spring-boot-starter-web<\/artifactId>/);
    assert.match(pom, /<artifactId>spring-boot-starter-liquibase<\/artifactId>/);
    assert.doesNotMatch(pom, /<artifactId>liquibase-core<\/artifactId>/);
    assert.match(
      pom,
      new RegExp(`<springdoc\\.version>${springdocVersion.replaceAll('.', '\\.')}<`),
    );
    assert.match(pom, /<artifactId>spring-boot-h2console<\/artifactId>/);
    assert.match(files.get('src/main/resources/application.yml'), /threads:[\s\S]*virtual:/);
    assert.doesNotMatch(files.get('src/main/resources/application.yml'), /probes:/);
  }
});

test('renders Java 17, 21, and 25 language levels and compiler settings', async () => {
  const cases = [
    {
      versions: { java: 17, springBoot: '3.5', angular: 20 },
      compilerPlugin: '3.13.0',
      greeting: /public record Greeting\(String message\)/,
      service: /var recipient = name == null/,
      moduleImport: false,
      virtualThreads: false,
    },
    {
      versions: { java: 21, springBoot: '4.1', angular: 22 },
      compilerPlugin: '3.13.0',
      greeting: /public sealed interface Greeting/,
      service: /return Greeting\.of\(name, LocalTime\.now\(clock\)\);/,
      moduleImport: false,
      virtualThreads: true,
    },
    {
      versions: { java: 25, springBoot: '4.1', angular: 22 },
      compilerPlugin: '3.14.1',
      greeting: /public sealed interface Greeting/,
      service: /return Greeting\.of\(name, LocalTime\.now\(clock\)\);/,
      moduleImport: true,
      virtualThreads: true,
    },
  ];

  for (const item of cases) {
    const { java } = item.versions;
    const maven = await renderProject({
      database: 'h2',
      buildTool: 'maven',
      versions: item.versions,
    });
    const pom = maven.get('pom.xml');
    assert.match(pom, new RegExp(`<java\\.version>${java}</java\\.version>`));
    assert.match(
      pom,
      new RegExp(`<maven\\.compiler\\.release>${java}</maven\\.compiler\\.release>`),
    );
    assert.match(
      pom,
      new RegExp(
        `<artifactId>maven-compiler-plugin</artifactId>\\s*<version>${item.compilerPlugin.replaceAll('.', '\\.')}</version>`,
      ),
    );
    assert.match(pom, /<release>\$\{maven\.compiler\.release\}<\/release>/);
    assert.match(pom, /<parameters>true<\/parameters>/);

    const gradle = await renderProject({
      database: 'h2',
      buildTool: 'gradle',
      versions: item.versions,
    });
    const buildFile = gradle.get('build.gradle.kts');
    assert.match(buildFile, new RegExp(`JavaLanguageVersion\\.of\\(${java}\\)`));
    assert.match(buildFile, new RegExp(`options\\.release\\.set\\(${java}\\)`));
    assert.match(buildFile, /options\.compilerArgs\.add\("-parameters"\)/);

    const applicationYml = maven.get('src/main/resources/application.yml');
    if (item.virtualThreads) {
      assert.match(applicationYml, /threads:\s*\n\s*virtual:\s*\n\s*enabled: true/);
    } else {
      assert.doesNotMatch(applicationYml, /threads:\s*\n\s*virtual:/);
    }

    const greeting = maven.get('src/main/java/com/acme/shop/domain/Greeting.java');
    assert.match(greeting, item.greeting);
    assert.match(
      maven.get('src/main/java/com/acme/shop/service/GreetingService.java'),
      item.service,
    );
    if (item.moduleImport) {
      assert.match(greeting, /import module java\.base;/);
      assert.doesNotMatch(greeting, /import java\.time\./);
    } else {
      assert.doesNotMatch(greeting, /import module java\.base;/);
    }
  }

  const java25Maven = await renderProject({
    database: 'h2',
    buildTool: 'maven',
    docker: true,
    versions: { java: 25, springBoot: '4.1', angular: 22 },
  });
  assert.match(java25Maven.get('Dockerfile'), /FROM maven:3\.9-eclipse-temurin-25-alpine/);
  assert.match(java25Maven.get('Dockerfile'), /FROM eclipse-temurin:25-jre-alpine/);

  const java17Gradle = await renderProject({
    database: 'h2',
    buildTool: 'gradle',
    docker: true,
    versions: { java: 17, springBoot: '3.5', angular: 20 },
  });
  assert.match(java17Gradle.get('Dockerfile'), /FROM gradle:8\.14\.3-jdk17-alpine/);
  assert.match(java17Gradle.get('Dockerfile'), /FROM eclipse-temurin:17-jre-alpine/);

  const java25Gradle = await renderProject({
    database: 'h2',
    buildTool: 'gradle',
    docker: true,
    versions: { java: 25, springBoot: '4.1', angular: 22 },
  });
  assert.match(java25Gradle.get('Dockerfile'), /FROM gradle:9\.1\.0-jdk25-alpine/);
});

test('renders entity artifacts and a Flyway migration for configured entities', async () => {
  const product = {
    name: 'Product',
    relations: [],
    fields: [
      { name: 'name', type: 'String', required: true, maxLength: 120, validations: [] },
      { name: 'price', type: 'BigDecimal', required: true, min: 0, validations: [] },
      { name: 'createdAt', type: 'Instant', required: true, validations: [] },
    ],
  };
  const options = { entities: [product] };
  const files = await renderProject(options);
  const migration = await renderEntityMigration(
    options,
    product,
    'resources/db/migration/CreateTable.sql.hbs',
  );

  assert.match(files.get('src/main/java/com/acme/shop/domain/Product.java'), /class Product/);
  assert.match(
    files.get('src/main/java/com/acme/shop/domain/Product.java'),
    /@Entity[\s\S]*@Table\(name = "products"\)/,
  );
  assert.match(
    files.get('src/main/java/com/acme/shop/controller/ProductController.java'),
    /@RequestMapping\("\/api\/products"\)/,
  );
  assert.match(migration, /CREATE TABLE products[\s\S]*name VARCHAR\(120\) NOT NULL/);
  assert.match(migration, /created_at TIMESTAMP WITH TIME ZONE NOT NULL/);
  assert.match(
    files.get('src/main/java/com/acme/shop/web/dto/ProductRequest.java'),
    /import java\.math\.BigDecimal;/,
  );
  assert.match(
    files.get('src/main/java/com/acme/shop/web/dto/ProductRequest.java'),
    /import java\.time\.Instant;/,
  );
  assert.match(
    files.get('src/main/java/com/acme/shop/web/dto/ProductResponse.java'),
    /import java\.math\.BigDecimal;/,
  );
  assert.match(
    files.get('src/main/java/com/acme/shop/service/ProductService.java'),
    /entity\.setId\(id\)/,
  );
  assert.match(
    files.get('src/main/java/com/acme/shop/config/ApplicationConfig.java'),
    /package com\.acme\.shop\.config;/,
  );
  assert.ok(files.has('src/main/java/com/acme/shop/repository/ProductRepository.java'));
  assert.ok(files.has('src/main/java/com/acme/shop/exception/ProductNotFoundException.java'));
  assert.ok(files.has('src/main/java/com/acme/shop/web/mapper/ProductMapper.java'));
  assert.equal(
    [...files.keys()].some((destination) =>
      /\/((application)|(infrastructure))\//.test(destination),
    ),
    false,
  );
});

test('applies the selected Java language level to entity artifacts', async () => {
  const category = {
    name: 'Category',
    relations: [],
    fields: [{ name: 'name', type: 'String', required: true, validations: [] }],
  };
  const product = {
    name: 'Product',
    relations: [{ type: 'many-to-many', target: 'Category', field: 'categories' }],
    fields: [
      { name: 'name', type: 'String', required: true, maxLength: 120, validations: [] },
      { name: 'price', type: 'BigDecimal', required: true, min: 0, validations: [] },
      { name: 'createdAt', type: 'Instant', required: true, validations: [] },
    ],
  };
  const cases = [
    { versions: { java: 17, springBoot: '3.5', angular: 20 }, moduleImport: false },
    { versions: { java: 21, springBoot: '4.1', angular: 22 }, moduleImport: false },
    { versions: { java: 25, springBoot: '4.1', angular: 22 }, moduleImport: true },
  ];
  const entityFiles = [
    'src/main/java/com/acme/shop/domain/Product.java',
    'src/main/java/com/acme/shop/service/ProductService.java',
    'src/main/java/com/acme/shop/repository/ProductRepository.java',
    'src/main/java/com/acme/shop/exception/ProductNotFoundException.java',
    'src/main/java/com/acme/shop/controller/ProductController.java',
    'src/main/java/com/acme/shop/web/dto/ProductRequest.java',
    'src/main/java/com/acme/shop/web/dto/ProductResponse.java',
    'src/main/java/com/acme/shop/web/mapper/ProductMapper.java',
  ];

  for (const item of cases) {
    const files = await renderProject({ versions: item.versions, entities: [product, category] });
    for (const file of entityFiles) {
      const contents = files.get(file);
      assert.ok(contents, `${file} should be rendered for Java ${item.versions.java}`);
      if (item.moduleImport) {
        assert.match(contents, /^import module java\.base;$/m, file);
        assert.doesNotMatch(contents, /^import java\./m, file);
      } else {
        assert.doesNotMatch(contents, /^import module /m, file);
        assert.match(contents, /^import java\./m, file);
      }
      assert.match(contents, /<cleanstack:user-code id=/, file);
    }
  }

  // Artifacts with no java.base types must not emit an empty module import.
  const noJavaImports = await renderProject({
    versions: { java: 25, springBoot: '4.1', angular: 22 },
    entities: [
      { name: 'Note', relations: [], fields: [{ name: 'text', type: 'String', validations: [] }] },
    ],
  });
  for (const file of [
    'src/main/java/com/acme/shop/web/dto/NoteRequest.java',
    'src/main/java/com/acme/shop/web/mapper/NoteMapper.java',
  ]) {
    assert.doesNotMatch(noJavaImports.get(file), /^import (?:module )?java\./m, file);
  }
});

test('keeps server-generated fields out of requests and initializes them', async () => {
  const product = {
    name: 'Product',
    relations: [],
    fields: [
      { name: 'name', type: 'String', required: true, validations: [] },
      { name: 'active', type: 'boolean', required: true, default: true, validations: [] },
      { name: 'createdAt', type: 'Instant', required: true, generated: true, validations: [] },
      { name: 'updatedAt', type: 'Instant', generated: true, validations: [] },
    ],
  };
  const files = await renderProject({ entities: [product] });

  const request = files.get('src/main/java/com/acme/shop/web/dto/ProductRequest.java');
  assert.doesNotMatch(request, /createdAt|updatedAt/);
  assert.doesNotMatch(request, /import jakarta\.validation\.constraints\.\*/);
  assert.match(request, /import jakarta\.validation\.constraints\.NotNull;/);
  assert.match(request, /@NotNull String name/);
  assert.match(request, /boolean active/);
  assert.doesNotMatch(request, /@NotNull boolean active/);

  const entity = files.get('src/main/java/com/acme/shop/domain/Product.java');
  assert.match(entity, /public boolean isActive\(\)/);
  assert.doesNotMatch(entity, /public boolean getActive\(\)/);
  assert.match(entity, /public void setName\(String name\)/);
  assert.match(entity, /@Column\(name = "created_at", nullable = false, updatable = false\)/);
  assert.match(entity, /@PrePersist/);
  assert.match(entity, /this\.createdAt = Instant\.now\(\);/);
  assert.match(entity, /@PreUpdate/);
  assert.match(entity, /this\.updatedAt = Instant\.now\(\);/);

  const mapper = files.get('src/main/java/com/acme/shop/web/mapper/ProductMapper.java');
  assert.match(mapper, /request\.name\(\)/);
  assert.doesNotMatch(mapper, /request\.createdAt\(\)|request\.updatedAt\(\)/);
  assert.match(mapper, /entity\.isActive\(\)/);
  assert.doesNotMatch(mapper, /entity\.getActive\(\)/);
  assert.match(mapper, /public void copyToEntity\(ProductRequest request, Product entity\)/);
  assert.match(mapper, /entity\.setName\(request\.name\(\)\)/);

  const controller = files.get('src/main/java/com/acme/shop/controller/ProductController.java');
  assert.match(controller, /var entity = service\.get\(id\);/);
  assert.match(controller, /mapper\.copyToEntity\(request, entity\);/);
  assert.match(controller, /service\.update\(id, entity\)/);
});

test('renders Liquibase changelogs and dependencies when selected', async () => {
  const product = {
    name: 'Product',
    relations: [],
    fields: [
      { name: 'name', type: 'String', required: true, validations: [] },
      { name: 'active', type: 'boolean', required: true, default: true, validations: [] },
    ],
  };
  const options = { migrationTool: 'liquibase', database: 'mysql', entities: [product] };
  const files = await renderProject(options);

  assert.ok(files.has('src/main/resources/db/changelog/db.changelog-master.xml'));
  assert.match(
    files.get('src/main/resources/db/changelog/db.changelog-master.xml'),
    /includeAll path="changes"/,
  );
  assert.ok(files.has('src/main/resources/db/changelog/changes/V1__baseline.xml'));
  assert.equal(files.has('src/main/resources/db/migration/V1__baseline.sql'), false);
  assert.match(
    files.get('src/main/resources/application.yml'),
    /liquibase:[\s\S]*db\.changelog-master\.xml/,
  );
  assert.doesNotMatch(files.get('src/main/resources/application.yml'), /flyway:/);
  assert.match(files.get('pom.xml'), /spring-boot-starter-liquibase/);
  assert.doesNotMatch(files.get('pom.xml'), /spring-boot-starter-flyway/);
  assert.doesNotMatch(files.get('pom.xml'), /org\.liquibase[\s\S]*liquibase-core/);

  const migration = await renderEntityMigration(
    options,
    product,
    'resources/db/changelog/changes/CreateTable.xml.hbs',
  );
  assert.match(migration, /<createTable tableName="products">/);
  assert.match(migration, /<column name="id" type="CHAR\(36\)">/);
  assert.match(migration, /defaultValueBoolean="true"/);
});

test('renders update and seed migration templates', async () => {
  const product = {
    name: 'Product',
    relations: [],
    fields: [
      { name: 'name', type: 'String', required: true, validations: [] },
      { name: 'price', type: 'BigDecimal', validations: [] },
    ],
  };
  const migration = {
    action: 'update',
    version: 3,
    description: 'Update table products.',
    fileName: 'V3__update_products_add_sku.sql',
    changesetId: '3-update-products',
    author: 'cleanstack',
    changes: [
      {
        kind: 'add-column',
        label: 'add_sku',
        description: 'Add column sku',
        statements: ['ALTER TABLE products ADD COLUMN sku VARCHAR(255);'],
        liquibase:
          '<addColumn tableName="products"><column name="sku" type="VARCHAR(255)"/></addColumn>',
      },
    ],
    seedStatements: [
      "INSERT INTO products (id, name) VALUES ('00000000-0000-4000-8000-000000000000', 'Sample');",
    ],
    liquibaseSeed: '',
    seedRows: [],
    hasSeedData: false,
  };

  const update = await renderEntityMigration(
    { database: 'postgresql' },
    product,
    'resources/db/migration/UpdateTable.sql.hbs',
    { migration },
  );
  assert.match(update, /ALTER TABLE products ADD COLUMN sku VARCHAR\(255\);/);
  assert.match(update, /migration\.update\.3/);

  const seed = await renderEntityMigration(
    { database: 'postgresql' },
    product,
    'resources/db/migration/SeedData.sql.hbs',
    { migration },
  );
  assert.match(seed, /INSERT INTO products/);
  assert.match(seed, /migration\.seed\.product/);

  const liquibase = await renderEntityMigration(
    { migrationTool: 'liquibase' },
    product,
    'resources/db/changelog/changes/UpdateTable.xml.hbs',
    { migration },
  );
  assert.match(liquibase, /<addColumn tableName="products">/);
  assert.match(liquibase, /changeSet id="3-update-products"/);
});

test('every built-in template is referenced by the manifest', async () => {
  const referenced = new Set(
    manifest.files.map((entry) => path.join(templateRoot, entry.template)),
  );

  async function collect(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        // Version overlays replace a shared template, so they are resolved by
        // the engine rather than listed as separate manifest entries.
        if (entry.name === 'versions' && directory === templateRoot) continue;
        await collect(entryPath);
      } else if (entry.name.endsWith('.hbs')) {
        assert.ok(
          referenced.has(entryPath),
          `${path.relative(templateRoot, entryPath)} is missing from manifest.json`,
        );
      }
    }
  }

  await collect(templateRoot);
});
