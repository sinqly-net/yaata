import {TestBed} from '@angular/core/testing';
import {provideHttpClient} from '@angular/common/http';
import {HttpTestingController, provideHttpClientTesting} from '@angular/common/http/testing';
import {environment} from 'root/environments/environment';
import {KeyValueStoreService} from './key-value-store.service';
import {KeyValueOperation, KeyValueOperationRequest} from 'types/KeyValueStore';

describe('KeyValueStoreService', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({providers: [provideHttpClient(), provideHttpClientTesting()]});
  });

  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('loads workspace-scoped templates and personal instances', () => {
    const service = TestBed.inject(KeyValueStoreService);
    const http = TestBed.inject(HttpTestingController);

    service.getTemplates('workspace-1').subscribe();
    const templates = http.expectOne(request => request.url === `${environment.backend_url}/kv/templates`);
    expect(templates.request.method).toBe('GET');
    expect(templates.request.params.get('workspaceId')).toBe('workspace-1');
    expect(templates.request.withCredentials).toBe(true);
    templates.flush([]);

    service.getInstances('workspace-1').subscribe();
    const instances = http.expectOne(request => request.url === `${environment.backend_url}/kv/instances`);
    expect(instances.request.method).toBe('GET');
    expect(instances.request.params.get('workspaceId')).toBe('workspace-1');
    expect(instances.request.withCredentials).toBe(true);
    instances.flush([]);
  });

  it('sends connection settings, path configuration, grants, and operations', () => {
    const service = TestBed.inject(KeyValueStoreService);
    const http = TestBed.inject(HttpTestingController);
    const payload = {
      workspaceId: 'workspace-1',
      providerId: 'consul',
      displayName: 'Development',
      storeKind: 'kv' as const,
      consul: {baseUrl: 'https://10.2.3.4:8501', allowHttpLoopback: false, timeoutSeconds: 3},
      credential: 'write-only-secret',
      operations: ['get', 'set'] as KeyValueOperation[],
      paths: [{id: 'path-1', name: 'API', basePath: 'services/api'}],
      grants: [{userId: 'user-2', operations: ['get'] as KeyValueOperation[]}],
    };

    service.createInstance(payload).subscribe();

    const request = http.expectOne(`${environment.backend_url}/kv/instances`);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual(payload);
    expect(request.request.withCredentials).toBe(true);
    request.flush({});
  });

  it('stores the active path per user and routes all data operations through the same endpoint', () => {
    const service = TestBed.inject(KeyValueStoreService);
    const http = TestBed.inject(HttpTestingController);
    const operation: KeyValueOperationRequest = {
      instanceId: 'instance-1',
      pathId: 'path-1',
      operation: 'set' as const,
      key: 'timeout',
      value: '30',
      options: {ifVersion: '7', encoding: 'utf8' as const},
    };

    service.selectPath('instance-1', 'path-1').subscribe();
    const selection = http.expectOne(`${environment.backend_url}/kv/instances/instance-1/selection`);
    expect(selection.request.method).toBe('PUT');
    expect(selection.request.body).toEqual({selectedPathId: 'path-1'});
    selection.flush({selectedPathId: 'path-1'});

    service.execute(operation).subscribe();
    const request = http.expectOne(`${environment.backend_url}/kv/operations`);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual(operation);
    expect(request.request.withCredentials).toBe(true);
    request.flush({});
  });

  it('supports removing and testing a connection', () => {
    const service = TestBed.inject(KeyValueStoreService);
    const http = TestBed.inject(HttpTestingController);

    service.testConnection('instance-1').subscribe();
    const test = http.expectOne(`${environment.backend_url}/kv/instances/instance-1/test`);
    expect(test.request.method).toBe('POST');
    test.flush({healthy: true});

    service.deleteInstance('instance-1').subscribe();
    const deletion = http.expectOne(`${environment.backend_url}/kv/instances/instance-1`);
    expect(deletion.request.method).toBe('DELETE');
    deletion.flush({deleted: true});
  });
});