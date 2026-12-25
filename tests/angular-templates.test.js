import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildToolchainContext, resolveVersions } from '../dist/core/versions.js';
import { TemplateEngine } from '../dist/templates/template-engine.js';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const templateRoot = path.join(repositoryRoot, 'templates', 'angular');
const manifest = JSON.parse(await readFile(path.join(templateRoot, 'manifest.json'), 'utf8'));

const OIDC_AUTH_MODES = new Set(['oidc', 'keycloak', 'auth0']);

function applies(entry, options) {
  return Object.entries(entry.when ?? {}).every(([key, expected]) =>
    Array.isArray(expected) ? expected.includes(options[key]) : options[key] === expected,
  );
}

function createContext(auth, requestedVersions) {
  const versions = resolveVersions(requestedVersions);
  const project = {
    name: 'demo-shop',
    packageName: 'com.acme.shop',
    entities: [],
    versions,
    options: {
      backend: true,
      frontend: true,
      database: 'postgresql',
      auth,
      buildTool: 'maven',
      docker: false,
      migrationTool: 'flyway',
      seed: false,
      dryRun: false,
      outputDir: '.',
    },
  };
  return {
    project,
    versions,
    toolchain: buildToolchainContext(versions),
    entities: [],
    ApplicationName: 'DemoShop',
  };
}

async function renderProject(auth, requestedVersions) {
  const context = createContext(auth, requestedVersions);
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
    const items = entry.forEach === 'entities' ? [] : [undefined];
    for (const item of items) {
      const entryContext = item ? { ...context, entity: item } : context;
      files.set(entry.destination, await engine.render(`angular/${entry.template}`, entryContext));
    }
  }
  return files;
}

test('renders JWT login, profile, guard, and token interceptor', async () => {
  const files = await renderProject('jwt');

  assert.match(files.get('src/app/core/auth/auth.service.ts'), /TOKEN_KEY/);
  assert.match(files.get('src/app/core/auth/auth.guard.ts'), /canActivate|CanActivateFn/);
  assert.match(files.get('src/app/core/auth/auth.interceptor.ts'), /Authorization/);
  assert.ok(files.has('src/app/pages/auth/login/login.component.ts'));
  assert.ok(files.has('src/app/pages/auth/profile/profile.component.ts'));
  assert.match(files.get('src/app/pages/auth/login/login.component.html'), /Access token/);
  assert.match(files.get('src/app/app.routes.ts'), /path: 'login'/);
  assert.match(files.get('src/app/app.routes.ts'), /path: 'profile'/);
  assert.match(files.get('src/app/app.routes.ts'), /canActivate: \[authGuard\]/);
  assert.match(files.get('src/app/app.config.ts'), /provideAppInitializer/);
  assert.match(files.get('src/app/app.config.ts'), /withInterceptors\(\[authInterceptor\]\)/);
  assert.doesNotMatch(files.get('src/app/app.config.ts'), /provideAuth/);
  assert.doesNotMatch(files.get('package.json'), /angular-auth-oidc-client/);
  assert.match(files.get('src/environments/environment.ts'), /authMode: 'jwt'/);
});

test('renders session login with CSRF bootstrap and cookie interceptor', async () => {
  const files = await renderProject('session');

  assert.match(files.get('src/app/core/auth/auth.service.ts'), /ensureCsrfToken/);
  assert.match(files.get('src/app/core/auth/auth.service.ts'), /URLSearchParams/);
  assert.match(files.get('src/app/core/auth/auth.interceptor.ts'), /withCredentials/);
  assert.match(files.get('src/app/pages/auth/login/login.component.html'), /Username/);
  assert.match(files.get('src/app/pages/auth/login/login.component.html'), /APP_SECURITY_USERNAME/);
  assert.match(files.get('src/app/app.config.ts'), /withInterceptors\(\[authInterceptor\]\)/);
  assert.doesNotMatch(files.get('package.json'), /angular-auth-oidc-client/);
  assert.match(files.get('src/environments/environment.ts'), /authMode: 'session'/);
});

test('renders OIDC login for Keycloak, Auth0, and generic providers', async () => {
  for (const auth of OIDC_AUTH_MODES) {
    const files = await renderProject(auth);

    assert.match(files.get('src/app/core/auth/auth.service.ts'), /OidcSecurityService/);
    assert.match(files.get('src/app/core/auth/auth.service.ts'), /checkAuth/);
    assert.match(files.get('package.json'), /angular-auth-oidc-client/);
    assert.match(files.get('src/app/app.config.ts'), /provideAuth/);
    assert.match(files.get('src/app/app.config.ts'), /environment\.oidc\.issuer/);
    assert.match(files.get('src/app/app.config.ts'), /withInterceptors\(\[authInterceptor\(\)\]\)/);
    assert.match(files.get('src/app/pages/auth/login/login.component.html'), /Continue with/);
    assert.match(files.get('src/environments/environment.ts'), new RegExp(`authMode: '${auth}'`));
    assert.match(files.get('src/environments/environment.ts'), /oidc: \{/);
    assert.equal(files.has('src/app/core/auth/auth.interceptor.ts'), false);
  }
});

test('omits authentication files and providers when authentication is disabled', async () => {
  const files = await renderProject('none');

  assert.equal(files.has('src/app/core/auth/auth.service.ts'), false);
  assert.equal(files.has('src/app/core/auth/auth.guard.ts'), false);
  assert.equal(files.has('src/app/core/auth/auth.interceptor.ts'), false);
  assert.equal(files.has('src/app/pages/auth/login/login.component.ts'), false);
  assert.equal(files.has('src/app/pages/auth/profile/profile.component.ts'), false);
  assert.doesNotMatch(files.get('src/app/app.routes.ts'), /authGuard/);
  assert.doesNotMatch(
    files.get('src/app/app.config.ts'),
    /AuthService|provideAppInitializer|provideAuth/,
  );
  assert.doesNotMatch(files.get('package.json'), /angular-auth-oidc-client/);
  assert.match(files.get('src/environments/environment.ts'), /authMode: 'none'/);
});

test('renders Angular 20 with Karma and an explicit zoneless provider', async () => {
  const files = await renderProject('none', { angular: 20, springBoot: '4.1', java: 21 });
  const packageJson = JSON.parse(files.get('package.json'));
  const angularJson = JSON.parse(files.get('angular.json'));

  assert.equal(packageJson.dependencies['@angular/core'], '^20.3.0');
  assert.equal(packageJson.devDependencies.typescript, '~5.9.2');
  assert.equal(packageJson.scripts.test, 'ng test');
  assert.equal(packageJson.devDependencies.vitest, undefined);
  assert.equal(packageJson.devDependencies.jsdom, undefined);
  assert.ok(packageJson.devDependencies['@types/jasmine']);
  assert.ok(packageJson.devDependencies.karma);
  assert.equal(angularJson.projects['demo-shop'].architect.test.builder, '@angular/build:karma');
  assert.match(files.get('tsconfig.spec.json'), /"outDir"/);
  assert.match(files.get('tsconfig.spec.json'), /"jasmine"/);
  assert.match(files.get('src/app/app.config.ts'), /provideZonelessChangeDetection\(\)/);
  assert.match(files.get('src/app/app.component.spec.ts'), /provideZonelessChangeDetection\(\)/);
  assert.match(files.get('src/app/pages/home/home.component.html'), /@defer \(on viewport\)/);
});

test('renders Angular 21 with Vitest and no redundant zoneless provider', async () => {
  const files = await renderProject('none', { angular: 21, springBoot: '4.0', java: 21 });
  const packageJson = JSON.parse(files.get('package.json'));
  const angularJson = JSON.parse(files.get('angular.json'));

  assert.equal(packageJson.dependencies['@angular/core'], '^21.2.0');
  assert.equal(packageJson.devDependencies.typescript, '~5.9.2');
  assert.equal(packageJson.devDependencies.vitest, '^4.0.8');
  assert.equal(packageJson.devDependencies.jsdom, '^28.0.0');
  assert.equal(packageJson.devDependencies.karma, undefined);
  assert.equal(
    angularJson.projects['demo-shop'].architect.test.builder,
    '@angular/build:unit-test',
  );
  assert.match(files.get('tsconfig.spec.json'), /"outDir"/);
  assert.match(files.get('tsconfig.spec.json'), /"vitest\/globals"/);
  assert.doesNotMatch(files.get('src/app/app.config.ts'), /provideZonelessChangeDetection/);
  assert.match(files.get('src/app/app.config.ts'), /provideBrowserGlobalErrorListeners\(\)/);
});

test('renders Angular 22 with the current Vitest and TypeScript versions', async () => {
  const files = await renderProject('none');
  const packageJson = JSON.parse(files.get('package.json'));
  const angularJson = JSON.parse(files.get('angular.json'));

  assert.equal(packageJson.dependencies['@angular/core'], '^22.2.0');
  assert.equal(packageJson.devDependencies.typescript, '~6.0.2');
  assert.equal(packageJson.devDependencies.vitest, '^5.0.0');
  assert.equal(packageJson.devDependencies.jsdom, '^30.0.0');
  assert.equal(
    angularJson.projects['demo-shop'].architect.test.builder,
    '@angular/build:unit-test',
  );
  assert.match(files.get('tsconfig.spec.json'), /"vitest\/globals"/);
  assert.doesNotMatch(files.get('tsconfig.spec.json'), /"outDir"/);
  assert.doesNotMatch(files.get('src/app/app.config.ts'), /provideZonelessChangeDetection/);
});

test('every Angular template is referenced by the manifest', async () => {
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
