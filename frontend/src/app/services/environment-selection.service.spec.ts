import {TestBed} from '@angular/core/testing';
import {signal} from '@angular/core';
import {EnvironmentSelectionService} from './environment-selection.service';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {CollectionService} from 'services/collection.service';
import {of, Subject, throwError} from 'rxjs';
import {Observable} from 'rxjs';
import {CollectionEnvironment} from 'types/CollectionEnvironment';
import {TranslateService} from '@ngx-translate/core';
import {LanguageService} from './language.service';

describe('EnvironmentSelectionService', () => {
  const collectionId = 'environment-service-test';
  const firstEnvironment = {id: 'environment-1', name: 'Development', variables: {HOST: 'dev.example.test'}};
  const selectedCollection = signal<any>({id: collectionId});
  const storage = new Map<string, string>();
  const collectionService = {
    getEnvironments: vi.fn((id: string): Observable<{environments: CollectionEnvironment[]}> =>
      of({environments: [firstEnvironment]})
    ),
  };
  const mockStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  };

  beforeEach(() => {
    storage.clear();
    vi.stubGlobal('localStorage', mockStorage);
    selectedCollection.set({id: collectionId});
    collectionService.getEnvironments.mockReset().mockReturnValue(of({environments: [firstEnvironment]}));
    TestBed.configureTestingModule({
      providers: [
        {provide: GlobalSelectionStore, useValue: {selectedCollection}},
        {provide: CollectionService, useValue: collectionService},
      ],
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('restores a valid environment per collection and clears deleted selections', () => {
    const service = TestBed.inject(EnvironmentSelectionService);
    service.selectCollection(collectionId);
    service.selectEnvironment(firstEnvironment.id);
    expect(service.selectedEnvironmentId()).toBe(firstEnvironment.id);

    collectionService.getEnvironments.mockReturnValue(of({environments: []}));
    service.selectCollection(collectionId);
    expect(service.selectedEnvironmentId()).toBeNull();
    expect(mockStorage.getItem(`yaata_collection_environment_${collectionId}`)).toBeNull();
  });

  it('restores the saved environment when returning to its collection', () => {
    const service = TestBed.inject(EnvironmentSelectionService);
    service.selectCollection(collectionId);
    service.selectEnvironment(firstEnvironment.id);

    selectedCollection.set({id: 'another-collection'});
    collectionService.getEnvironments.mockReturnValue(of({environments: []}));
    service.selectCollection('another-collection');
    expect(service.selectedEnvironmentId()).toBeNull();

    selectedCollection.set({id: collectionId});
    collectionService.getEnvironments.mockReturnValue(of({environments: [firstEnvironment]}));
    service.selectCollection(collectionId);
    expect(service.selectedEnvironmentId()).toBe(firstEnvironment.id);
  });

  it('ignores a late response from a previously selected collection', () => {
    const staleResponse = new Subject<{environments: Array<typeof firstEnvironment>}>();
    collectionService.getEnvironments.mockImplementation((id: string) =>
      id === collectionId ? staleResponse : of({environments: []})
    );
    const service = TestBed.inject(EnvironmentSelectionService);
    service.selectCollection(collectionId);
    selectedCollection.set({id: 'another-collection'});
    service.selectCollection('another-collection');
    staleResponse.next({environments: [firstEnvironment]});

    expect(service.environments()).toEqual([]);
    expect(service.selectedEnvironmentId()).toBeNull();
  });

  it('reports load errors without persisting an empty environment list', () => {
    storage.set(`yaata_collection_environment_${collectionId}`, firstEnvironment.id);
    collectionService.getEnvironments.mockReturnValue(throwError(() => new Error('offline')));
    const service = TestBed.inject(EnvironmentSelectionService);

    service.selectCollection(collectionId);

    expect(service.errorMessage()).toContain('nicht geladen');
    expect(service.environments()).toEqual([]);
    expect(mockStorage.getItem(`yaata_collection_environment_${collectionId}`)).toBe(firstEnvironment.id);
  });

  it('uses the loaded profile language without replacing the existing catalog', () => {
    TestBed.inject(LanguageService).setLanguage('en');
    collectionService.getEnvironments.mockReturnValue(throwError(() => new Error('offline')));
    const service = TestBed.inject(EnvironmentSelectionService);
    service.selectCollection(collectionId);
    expect(service.errorMessage()).toBe('Environments could not be loaded.');
    expect(TestBed.inject(TranslateService).instant('common.entries.add')).toBe('Add entry');
  });
});
