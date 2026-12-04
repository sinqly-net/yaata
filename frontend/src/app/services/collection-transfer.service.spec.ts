import {TestBed} from '@angular/core/testing';
import {of, throwError} from 'rxjs';
import {CollectionTransferService, CollectionImportError} from './collection-transfer.service';
import {FolderService} from 'services/folder.service';
import {RequestService} from 'services/request.service';
import {ParsedCollection} from 'utils/collection-transfer';
import {LanguageService} from 'services/language.service';

describe('CollectionTransferService', () => {
  let service: CollectionTransferService;
  let folderService: {createFolder: ReturnType<typeof vi.fn>};
  let requestService: {createRequest: ReturnType<typeof vi.fn>};

  const parsed: ParsedCollection = {
    name: 'Imported API',
    warnings: [],
    items: [
      {
        type: 'folder',
        name: 'Users',
        items: [{
          type: 'request',
          name: 'List users',
          request: {
            name: 'List users',
            method: 'GET',
            url: 'https://api.example.test/users',
            headers: [],
            query_params: [{key: 'active', value: 'true', disabled: false}],
            body: null,
          },
        }],
      },
    ],
  };

  beforeEach(() => {
    folderService = {
      createFolder: vi.fn((payload: {name: string; collection_id?: string; parent_id?: string}) => of({
        id: payload.collection_id ? 'root-folder' : 'nested-folder',
        name: payload.name,
        folders: [],
        requests: [],
        created_at: new Date(),
      })),
    };
    requestService = {createRequest: vi.fn(() => of({}))};
    TestBed.configureTestingModule({
      providers: [
        CollectionTransferService,
        {provide: FolderService, useValue: folderService},
        {provide: RequestService, useValue: requestService},
      ],
    });
    service = TestBed.inject(CollectionTransferService);
  });

  it('creates an import root and nested folders before importing requests', async () => {
    const result = await service.importIntoCollection(parsed, 'collection-1', undefined, 'Imported API');

    expect(result).toEqual({folders: 2, requests: 1});
    expect(folderService.createFolder).toHaveBeenNthCalledWith(1, {name: 'Imported API', collection_id: 'collection-1'});
    expect(folderService.createFolder).toHaveBeenNthCalledWith(2, {name: 'Users', parent_id: 'root-folder'});
    expect(requestService.createRequest).toHaveBeenCalledWith(expect.objectContaining({
      name: 'List users',
      folder_id: 'nested-folder',
      request_type: 'http',
      query_params: [{key: 'active', value: 'true', disabled: false}],
    }));
  });

  it('imports directly into a selected existing folder without creating an extra root', async () => {
    const rootItem = parsed.items[0];
    if (rootItem.type !== 'folder') throw new Error('Expected folder fixture');
    const nestedItem = rootItem.items[0];
    if (nestedItem.type !== 'request') throw new Error('Expected request fixture');

    await service.importIntoCollection({
      ...parsed,
      items: [{
        type: 'request',
        name: 'Direct request',
        request: {...nestedItem.request, name: 'Direct request'},
      }],
    }, 'collection-1', 'existing-folder');

    expect(folderService.createFolder).not.toHaveBeenCalled();
    expect(requestService.createRequest).toHaveBeenCalledWith(expect.objectContaining({folder_id: 'existing-folder'}));
  });

  it('creates native YAATA folders directly at collection level', async () => {
    const nativeCollection: ParsedCollection = {...parsed, sourceFormat: 'yaata'};

    const result = await service.importIntoCollection(nativeCollection, 'collection-1', undefined, undefined, true);

    expect(result).toEqual({folders: 1, requests: 1});
    expect(folderService.createFolder).toHaveBeenCalledTimes(1);
    expect(folderService.createFolder).toHaveBeenCalledWith({name: 'Users', collection_id: 'collection-1'});
    expect(requestService.createRequest).toHaveBeenCalledWith(expect.objectContaining({folder_id: 'root-folder'}));
  });

  it('reports the count of saved items when an API operation fails partway through', async () => {
    requestService.createRequest.mockReturnValue(throwError(() => ({error: {detail: 'No permission'}})));

    await expect(service.importIntoCollection(parsed, 'collection-1')).rejects.toMatchObject({
      name: 'CollectionImportError',
      completed: {folders: 2, requests: 0},
    } satisfies Partial<CollectionImportError>);
  });

  it('localizes import failures while retaining the original API error', async () => {
    const language = TestBed.inject(LanguageService);
    const originalError = {error: {detail: 'Servermeldung'}};
    language.setLanguage('en');
    try {
      requestService.createRequest.mockReturnValue(throwError(() => originalError));
      await expect(service.importIntoCollection(parsed, 'collection-1')).rejects.toMatchObject({
        message: 'The import was aborted prematurely.',
        completed: {folders: 2, requests: 0},
        originalError,
      });
    } finally {
      language.setLanguage('de');
    }
  });
});
