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
