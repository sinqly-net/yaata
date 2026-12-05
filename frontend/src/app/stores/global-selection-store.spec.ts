import {TestBed} from '@angular/core/testing';
import {Router} from '@angular/router';
import {WorkspaceService} from 'services/workspace';
import {GlobalSelectionStore} from './global-selection-store';
import {of} from 'rxjs';

describe('GlobalSelectionStore workspace removal', () => {
  const firstWorkspace = {
    id: 'access-1',
    permissions: 'write',
    workspace: {id: 'ws-1', name: 'First', collections: [{id: 'col-1', name: 'First collection'}]},
  };
  const secondWorkspace = {
    id: 'access-2',
    permissions: 'read',
    workspace: {id: 'ws-2', name: 'Second', collections: [{id: 'col-2', name: 'Second collection'}]},
  };
  const router = {navigate: vi.fn()};
  const workspaceService = {
    loadUserPermittedWorkspaces: vi.fn(() => of([firstWorkspace, secondWorkspace])),
  };

  beforeEach(() => {
    router.navigate.mockClear();
    workspaceService.loadUserPermittedWorkspaces.mockReturnValue(of([firstWorkspace, secondWorkspace]));
    TestBed.configureTestingModule({
      providers: [
        {provide: WorkspaceService, useValue: workspaceService},
        {provide: Router, useValue: router},
      ],
    });
  });

  it('selects and navigates to another permitted workspace after removal', () => {
    const store = TestBed.inject(GlobalSelectionStore);
    store.init();
    store.selectWorkspace('ws-1');
    store.selectCollection('col-1');
    router.navigate.mockClear();

    store.removeWorkspace('ws-1');

    expect(store.permittedWorkspaces()).toEqual([secondWorkspace]);
    expect(store.selectedWorkspace?.()).toEqual(secondWorkspace);
    expect(store.selectedCollection?.()).toEqual(secondWorkspace.workspace.collections[0]);
    expect(router.navigate).toHaveBeenCalledWith(['workspace', 'ws-2']);
  });

  it('clears selection and navigates to the workspace entry when the last workspace is removed', () => {
    const store = TestBed.inject(GlobalSelectionStore);
    workspaceService.loadUserPermittedWorkspaces.mockReturnValue(of([firstWorkspace]));
    store.init();
    store.selectWorkspace('ws-1');
    store.selectCollection('col-1');
    router.navigate.mockClear();

    store.removeWorkspace('ws-1');

    expect(store.permittedWorkspaces()).toEqual([]);
    expect(store.selectedWorkspace?.()).toBeUndefined();
    expect(store.selectedCollection?.()).toBeUndefined();
    expect(store.isLoading()).toBe(false);
    expect(router.navigate).toHaveBeenCalledWith(['/workspace']);
  });
});