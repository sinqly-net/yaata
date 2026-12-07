import {Routes} from '@angular/router';
import {Workspace} from 'components/workspace/workspace';

export const routes: Routes = [
  {
    path: 'workspace',
    children: [
      {
        path: ':workspace_id',
        children: [
          {
            path: '',
            component: Workspace,
          },
          {
            path: 'stores',
            loadComponent: () => import('components/key-value-stores/key-value-stores.component').then(module => module.KeyValueStoresComponent),
          },
          {
            path: 'collection',
            children: [
              {
                path: ':collection_id',
                loadComponent: () => import('components/collection/collection').then(module => module.Collection),
              }
            ]
          }
        ]
      },
    ]
  },
  {
    path: '**',
    redirectTo: 'workspace',
  }
];
