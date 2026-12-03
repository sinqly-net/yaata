import {provideHttpClient} from '@angular/common/http';
import {HttpTestingController, provideHttpClientTesting} from '@angular/common/http/testing';
import {TestBed} from '@angular/core/testing';
import {UUID} from 'types/UUID';
import {FolderService} from './folder.service';

describe('FolderService OpenAPI sync', () => {
  let service: FolderService;
  let httpTesting: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(FolderService);
    httpTesting = TestBed.inject(HttpTestingController);
  });

  afterEach(() => httpTesting.verify());

  it('fetches the linked document without cookies and posts parsed operations to YAATA', async () => {
    const specUrl = 'https://api.example.test/openapi.json';
    const document = {
      openapi: '3.0.0',
      paths: {'/health': {get: {tags: ['Health'], summary: 'Check health'}}},
    };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      url: specUrl,
      json: vi.fn().mockResolvedValue(document),
    } as unknown as Response);

    const syncPromise = service.syncOpenApi('folder-1' as UUID, specUrl);
    let syncRequests = [] as ReturnType<HttpTestingController['match']>;
    await vi.waitFor(() => {
      syncRequests = httpTesting.match(request => request.url.endsWith('/folder/folder-1/openapi/sync'));
      expect(syncRequests).toHaveLength(1);
    });
    syncRequests[0].flush({created: 1, updated: 0, unchanged: 0});

    await expect(syncPromise).resolves.toEqual({created: 1, updated: 0, unchanged: 0});
    expect(fetchSpy).toHaveBeenCalledWith(specUrl, {credentials: 'omit', mode: 'cors'});
    expect(syncRequests[0].request.withCredentials).toBe(true);
    expect(syncRequests[0].request.body.operations).toMatchObject([
      {method: 'GET', path: '/health', tags: ['Health'], name: 'Check health'},
    ]);
  });
});