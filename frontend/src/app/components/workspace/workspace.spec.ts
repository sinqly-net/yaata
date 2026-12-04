import {ComponentFixture, TestBed} from '@angular/core/testing';
import {signal} from '@angular/core';
import {ActivatedRoute, Router} from '@angular/router';
import {of} from 'rxjs';
import {Workspace} from './workspace';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {WorkspaceService} from 'services/workspace';
import {CollectionService} from 'services/collection.service';

describe('Workspace', () => {
  let fixture: ComponentFixture<Workspace>;

  const previousCollection = {id: 'old-col', name: 'Old collection', folders: []};
  const targetCollection = {id: 'target-col', name: 'Target collection', folders: []};
  const targetWorkspaceAccess = {
    id: 'access-2',
    workspace: {
      id: 'ws-2',
      name: 'Target workspace',
      collections: [targetCollection],
    },
  };
  const selectedWorkspace = signal({
    id: 'access-1',
    workspace: {id: 'ws-1', name: 'Previous workspace', collections: [previousCollection]},
  });
  const selectedCollection = signal(previousCollection);
  const mockGlobalStore = {
    selectedWorkspace,
    selectedCollection,
    selectWorkspace: vi.fn(() => targetWorkspaceAccess),
    selectCollection: vi.fn((id: string) => targetWorkspaceAccess.workspace.collections.find(collection => collection.id === id)),
  };
  const mockRouter = {navigate: vi.fn()};

  beforeEach(async () => {
    selectedWorkspace.set({
      id: 'access-1',
      workspace: {id: 'ws-1', name: 'Previous workspace', collections: [previousCollection]},
    });
    selectedCollection.set(previousCollection);
    mockGlobalStore.selectWorkspace.mockClear();
    mockGlobalStore.selectCollection.mockClear();
    mockRouter.navigate.mockClear();

    await TestBed.configureTestingModule({
      imports: [Workspace],
      providers: [
        {provide: GlobalSelectionStore, useValue: mockGlobalStore},
        {provide: CollectionService, useValue: {
          createCollection: vi.fn(),
          getEnvironments: vi.fn(() => of({environments: []})),
          updateEnvironments: vi.fn(() => of({environments: []})),
        }},
        {provide: WorkspaceService, useValue: {
          getWorkspaceAccess: vi.fn(() => of([])),
          updateWorkspace: vi.fn(() => of(targetWorkspaceAccess.workspace)),
          shareWorkspace: vi.fn(() => of({})),
          revokeWorkspaceAccess: vi.fn(() => of({})),
        }},
        {provide: Router, useValue: mockRouter},
        {provide: ActivatedRoute, useValue: {params: of({workspace_id: 'ws-2'})}},
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(Workspace);
    fixture.detectChanges();
  });

  it('should navigate using a collection from the newly selected workspace', () => {
    expect(mockGlobalStore.selectWorkspace).toHaveBeenCalledWith('ws-2');
    expect(mockGlobalStore.selectCollection).toHaveBeenCalledWith('target-col');
    expect(mockRouter.navigate).toHaveBeenCalledWith(['workspace', 'ws-2', 'collection', 'target-col']);
    expect(mockRouter.navigate).not.toHaveBeenCalledWith(['workspace', 'ws-2', 'collection', 'old-col']);
  });
});