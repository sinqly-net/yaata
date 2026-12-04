import {TestBed} from '@angular/core/testing';
import {provideHttpClient} from '@angular/common/http';
import {HttpTestingController, provideHttpClientTesting} from '@angular/common/http/testing';
import {CollectionService} from './collection.service';
import {environment} from 'root/environments/environment';

describe('CollectionService', () => {
  it('sends the collection name and workspace to the backend', () => {
    TestBed.configureTestingModule({providers: [provideHttpClient(), provideHttpClientTesting()]});
    const service = TestBed.inject(CollectionService);
    const http = TestBed.inject(HttpTestingController);
    service.createCollection('ws-1', 'API').subscribe();
    const request = http.expectOne(`${environment.backend_url}/collection`);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({workspace_id: 'ws-1', name: 'API'});
    expect(request.request.withCredentials).toBe(true);
    request.flush({id: 'col-1', name: 'API', folders: []});
    http.verify();
  });

  it('sends a reorder request scoped to the collection', () => {
    TestBed.configureTestingModule({providers: [provideHttpClient(), provideHttpClientTesting()]});
    const service = TestBed.inject(CollectionService);
    const http = TestBed.inject(HttpTestingController);
    const item = {
      item_type: 'request' as const,
      item_id: 'request-1',
      target_parent_id: 'folder-2',
      target_index: 1,
    };

    service.reorderItem('collection-1', item).subscribe();

    const request = http.expectOne(`${environment.backend_url}/collection/collection-1/reorder`);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual(item);
    expect(request.request.withCredentials).toBe(true);
    request.flush({message: 'ok'});
    http.verify();
  });

  it('updates environments scoped to the collection', () => {
    TestBed.configureTestingModule({providers: [provideHttpClient(), provideHttpClientTesting()]});
    const service = TestBed.inject(CollectionService);
    const http = TestBed.inject(HttpTestingController);
    const environments = [{id: 'env-1', name: 'Development', variables: {HOST: 'dev.example.test'}}];

    service.updateEnvironments('collection-1', environments).subscribe();

    const request = http.expectOne(`${environment.backend_url}/collection/collection-1/environments`);
    expect(request.request.method).toBe('PUT');
    expect(request.request.body).toEqual({environments});
    expect(request.request.withCredentials).toBe(true);
    request.flush({environments});
    http.verify();
  });

  it('loads personal environments scoped to the collection', () => {
    TestBed.configureTestingModule({providers: [provideHttpClient(), provideHttpClientTesting()]});
    const service = TestBed.inject(CollectionService);
    const http = TestBed.inject(HttpTestingController);

    service.getEnvironments('collection-1').subscribe();

    const request = http.expectOne(`${environment.backend_url}/collection/collection-1/environments`);
    expect(request.request.method).toBe('GET');
    expect(request.request.withCredentials).toBe(true);
    request.flush({environments: []});
    http.verify();
  });
});