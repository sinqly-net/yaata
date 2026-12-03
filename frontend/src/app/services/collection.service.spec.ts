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
});