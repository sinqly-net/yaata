import {TestBed} from '@angular/core/testing';
import {signal} from '@angular/core';
import {of, throwError} from 'rxjs';
import {RequestMoveService} from './request-move.service';
import {CollectionService} from 'services/collection.service';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {LanguageService} from 'services/language.service';
import {WorkspaceCollaborationService} from 'services/workspace-collaboration.service';

describe('RequestMoveService', () => {
  let service: RequestMoveService;
  let collectionService: {reorderItem: ReturnType<typeof vi.fn>};
  let globalSelectionStore: {reloadWorkspaces: ReturnType<typeof vi.fn>; selectedCollection: () => unknown};
  let collaboration: {
    canEdit: ReturnType<typeof vi.fn>;
    acquireLock: ReturnType<typeof vi.fn>;
    releaseLock: ReturnType<typeof vi.fn>;
    lockOwner: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    collectionService = {reorderItem: vi.fn(() => of({message: 'ok'}))};
    globalSelectionStore = {reloadWorkspaces: vi.fn(), selectedCollection: signal(undefined)};
    collaboration = {
      canEdit: vi.fn(() => true),
      acquireLock: vi.fn(),
      releaseLock: vi.fn(),
      lockOwner: vi.fn(() => undefined),
    };
    TestBed.configureTestingModule({
      providers: [
        RequestMoveService,
        {provide: CollectionService, useValue: collectionService},
        {provide: GlobalSelectionStore, useValue: globalSelectionStore},
        {provide: WorkspaceCollaborationService, useValue: collaboration},
      ],
    });
    service = TestBed.inject(RequestMoveService);
  });

  it('sends the item reorder and reloads the same collection', async () => {
    await service.moveRequest('request-1', 'folder-from', 'folder-to', 'collection-1', 2);

    expect(collectionService.reorderItem).toHaveBeenCalledWith('collection-1', {
      item_type: 'request',
      item_id: 'request-1',
      target_parent_id: 'folder-to',
      target_index: 2,
    });
    expect(globalSelectionStore.reloadWorkspaces).toHaveBeenCalledWith('collection-1');
    expect(service.errorMessage()).toBeNull();
    expect(collaboration.acquireLock).toHaveBeenCalledWith('collection', 'collection-1');
    expect(collaboration.releaseLock).toHaveBeenCalledWith('collection', 'collection-1');
  });

  it('does not send an update when the request is dropped back into its source folder', async () => {
    await service.moveRequest('request-1', 'folder-from', 'folder-from', 'collection-1');

    expect(collectionService.reorderItem).not.toHaveBeenCalled();
    expect(globalSelectionStore.reloadWorkspaces).not.toHaveBeenCalled();
  });

  it('exposes API errors without reloading the collection', async () => {
    collectionService.reorderItem.mockReturnValue(throwError(() => ({error: {detail: 'No write access'}})));

    await service.moveRequest('request-1', 'folder-from', 'folder-to', 'collection-1', 0);

    expect(service.errorMessage()).toBe('No write access');
    expect(globalSelectionStore.reloadWorkspaces).not.toHaveBeenCalled();
  });

  it('does not send a reorder when another user holds the item lock', async () => {
    collaboration.canEdit.mockImplementation((resourceType: string, resourceId: string) => !(resourceType === 'request' && resourceId === 'request-1'));
    collaboration.lockOwner.mockReturnValue({mine: false, userName: 'Alex'});

    await service.moveRequest('request-1', 'folder-from', 'folder-to', 'collection-1');

    expect(collectionService.reorderItem).not.toHaveBeenCalled();
    expect(service.errorMessage()).toBe('Das Element wird von Alex bearbeitet.');
  });

  it('localizes its fallback while preserving API details', async () => {
    const language = TestBed.inject(LanguageService);
    language.setLanguage('en');
    try {
      collectionService.reorderItem.mockReturnValue(throwError(() => ({})));
      await service.moveTreeItem('folder', 'folder-1', null, 0, 'collection-1');
      expect(service.errorMessage()).toBe('The item could not be moved or reordered.');

      collectionService.reorderItem.mockReturnValue(throwError(() => ({error: {detail: 'Servermeldung'}})));
      await service.moveTreeItem('folder', 'folder-1', null, 0, 'collection-1');
      expect(service.errorMessage()).toBe('Servermeldung');
    } finally {
      language.setLanguage('de');
    }
  });

  it('sends folder reorder data to the same endpoint', async () => {
    await service.moveTreeItem('folder', 'folder-1', null, 0, 'collection-1');

    expect(collectionService.reorderItem).toHaveBeenCalledWith('collection-1', {
      item_type: 'folder',
      item_id: 'folder-1',
      target_parent_id: null,
      target_index: 0,
    });
    expect(globalSelectionStore.reloadWorkspaces).toHaveBeenCalledWith('collection-1');
  });
});
