import {TestBed} from '@angular/core/testing';
import {Router} from '@angular/router';
import {GlobalSelectionStore} from './global-selection-store';
import {WorkspaceService} from 'services/workspace';
import {WorkspaceAccess} from 'types/WorkspaceAccess';
import {Collection} from 'types/Collection';

describe('GlobalSelectionStore collection creation', () => {
  const date = new Date();
  const access = (id: string): WorkspaceAccess => ({
    id: `access-${id}`, permissions: 'write', created_at: date,
    workspace: {id, name: id, created_at: date, collections: []},
  });
  const collection: Collection = {id: 'col-1', name: 'API', folders: [], created_at: date};

  beforeEach(() => TestBed.configureTestingModule({providers: [
    {provide: WorkspaceService, useValue: {}},
    {provide: Router, useValue: {navigate: vi.fn()}},
  ]}));

  it('updates and selects the collection in the current workspace', () => {
    const store = TestBed.inject(GlobalSelectionStore);
    store.addWorkspace(access('ws-1'));
    store.addCollection('ws-1', collection);
    expect(store.selectedCollection?.()).toEqual(collection);
    expect(store.selectedWorkspace?.()?.workspace.collections).toEqual([collection]);
    expect(store.permittedWorkspaces()[0].workspace.collections).toEqual([collection]);
    store.addCollection('ws-1', collection);
    expect(store.selectedWorkspace?.()?.workspace.collections).toEqual([collection]);
  });

  it('updates the original workspace without changing the current selection', () => {
    const store = TestBed.inject(GlobalSelectionStore);
    store.addWorkspace(access('ws-1'));
    store.addWorkspace(access('ws-2'));
    store.addCollection('ws-1', collection);
    expect(store.selectedWorkspace?.()?.workspace.id).toBe('ws-2');
    expect(store.selectedCollection?.()).toBeUndefined();
    expect(store.permittedWorkspaces()[0].workspace.collections).toEqual([collection]);
  });
});