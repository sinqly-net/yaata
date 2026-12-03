import {TestBed} from '@angular/core/testing';
import {of, throwError} from 'rxjs';
import {RequestMoveService} from './request-move.service';
import {RequestService} from 'services/request.service';
import {GlobalSelectionStore} from 'stores/global-selection-store';

describe('RequestMoveService', () => {
  let service: RequestMoveService;
  let requestService: {updateRequest: ReturnType<typeof vi.fn>};
  let globalSelectionStore: {reloadWorkspaces: ReturnType<typeof vi.fn>};

  beforeEach(() => {
    requestService = {updateRequest: vi.fn(() => of({}))};
    globalSelectionStore = {reloadWorkspaces: vi.fn()};
    TestBed.configureTestingModule({
      providers: [
        RequestMoveService,
        {provide: RequestService, useValue: requestService},
        {provide: GlobalSelectionStore, useValue: globalSelectionStore},
      ],
    });
    service = TestBed.inject(RequestMoveService);
  });

  it('updates the request folder and reloads the same collection', async () => {
    await service.moveRequest('request-1', 'folder-from', 'folder-to', 'collection-1');

    expect(requestService.updateRequest).toHaveBeenCalledWith('request-1', {folder_id: 'folder-to'});
    expect(globalSelectionStore.reloadWorkspaces).toHaveBeenCalledWith('collection-1');
    expect(service.errorMessage()).toBeNull();
  });

  it('does not send an update when the request is dropped back into its source folder', async () => {
    await service.moveRequest('request-1', 'folder-from', 'folder-from', 'collection-1');

    expect(requestService.updateRequest).not.toHaveBeenCalled();
    expect(globalSelectionStore.reloadWorkspaces).not.toHaveBeenCalled();
  });

  it('exposes API errors without reloading the collection', async () => {
    requestService.updateRequest.mockReturnValue(throwError(() => ({error: {detail: 'No write access'}})));

    await service.moveRequest('request-1', 'folder-from', 'folder-to', 'collection-1');

    expect(service.errorMessage()).toBe('No write access');
    expect(globalSelectionStore.reloadWorkspaces).not.toHaveBeenCalled();
  });
});
