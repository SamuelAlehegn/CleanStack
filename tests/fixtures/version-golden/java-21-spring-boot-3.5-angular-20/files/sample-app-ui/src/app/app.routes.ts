import type { Routes } from '@angular/router';

import { AppLayoutComponent } from './layout/app-layout/app-layout.component';

export const routes: Routes = [
  {
    path: '',
    component: AppLayoutComponent,
    children: [
      {
        path: '',
        title: 'Overview',
        loadComponent: () =>
          import('./pages/home/home.component').then((module) => module.HomeComponent),
      },
      {
        path: 'settings',
        title: 'Settings',
        loadComponent: () =>
          import('./pages/settings/settings.component').then(
            (module) => module.SettingsComponent,
          ),
      },
      // <cleanstack:user-code id="routes.custom" checksum="sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855">
      // </cleanstack:user-code>
      // <cleanstack:entity-routes>
      // </cleanstack:entity-routes>
    ],
  },
  { path: '**', redirectTo: '' },
];
