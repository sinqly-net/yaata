import {ComponentFixture, TestBed} from '@angular/core/testing';
import {signal} from '@angular/core';
import {CollectionTransferModalComponent} from './collection-transfer-modal.component';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {CollectionTransferService, CollectionImportError} from 'services/collection-transfer.service';
import {LanguageService} from 'services/language.service';
import {WorkspaceCollaborationService} from 'services/workspace-collaboration.service';

describe('CollectionTransferModalComponent', () => {
  let fixture: ComponentFixture<CollectionTransferModalComponent>;
  let component: CollectionTransferModalComponent;
  let store: {selectedCollection: ReturnType<typeof signal>; reloadWorkspaces: ReturnType<typeof vi.fn>};
  let transferService: {importIntoCollection: ReturnType<typeof vi.fn>};
  const collaboration = {
    status: signal('connected'),
    canEdit: vi.fn(() => true),
    acquireLock: vi.fn(),
    releaseLock: vi.fn(),
    lockOwner: vi.fn(() => undefined),
  };

  beforeEach(async () => {
    store = {
      selectedCollection: signal({
        id: 'collection-1',
        name: 'Test API',
        folders: [{
          id: 'folder-1',
          name: 'Users',
          folders: [{id: 'folder-2', name: 'Admin', folders: [], requests: []}],
          requests: [],
        }],
      }),
      reloadWorkspaces: vi.fn(),
    };
    transferService = {importIntoCollection: vi.fn().mockResolvedValue({folders: 1, requests: 1})};

    await TestBed.configureTestingModule({
      imports: [CollectionTransferModalComponent],
      providers: [
        {provide: GlobalSelectionStore, useValue: store},
        {provide: CollectionTransferService, useValue: transferService},
        {provide: WorkspaceCollaborationService, useValue: collaboration},
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(CollectionTransferModalComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('parses pasted cURL and previews the request before import', () => {
    component.open();
    component.curlText.set("curl --request GET 'https://api.example.test/users'");
    component.parseInput();
    fixture.detectChanges();

    expect(component.parsed()?.items).toHaveLength(1);
    expect(component.requestCount()).toBe(1);
    expect(fixture.nativeElement.textContent).toContain('1 Anfragen');
  });

  it('reads supported Postman JSON and offers existing folders by their full path', () => {
    component.open();
    component.setSource('file');
    component.fileText.set(JSON.stringify({info: {name: 'Imported'}, item: []}));
    component.parseInput();
    fixture.detectChanges();

    expect(component.parsed()?.name).toBe('Imported');
    expect(component.availableFolders().map(folder => folder.name)).toEqual(['Users', 'Users / Admin']);
    expect(fixture.nativeElement.textContent).toContain('YAATA-Collection v1');
  });

  it('updates parser errors and warnings when changing languages', () => {
    const language = TestBed.inject(LanguageService);
    component.open();
    component.setSource('file');
    component.fileText.set('{');
    component.parseInput();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('kein gültiges JSON');

    language.setLanguage('en');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('valid JSON');

    component.fileText.set(JSON.stringify({info: {}, item: [{name: 'Custom', request: {method: 'CUSTOM', url: 'https://example.test'}}]}));
    component.parseInput();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('CUSTOM');
    expect(fixture.nativeElement.textContent).toContain('not supported');

    language.setLanguage('de');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('wird nicht unterstützt');
  });

  it('imports into the selected collection and refreshes the workspace state', async () => {
    component.open();
    component.curlText.set("curl 'https://api.example.test/users'");
    component.parseInput();
    component.newFolderName.set('Imported requests');

    await component.importItems();

    expect(transferService.importIntoCollection).toHaveBeenCalledWith(
      expect.objectContaining({name: 'cURL Import'}),
      'collection-1',
      undefined,
      'Imported requests',
      false,
    );
    expect(store.reloadWorkspaces).toHaveBeenCalledWith('collection-1');
    expect(component.isOpen()).toBe(false);
  });

  it('shows partial-write information and reloads after a failed import', async () => {
    transferService.importIntoCollection.mockRejectedValue(new CollectionImportError(
      'Stopped',
      {folders: 1, requests: 2},
      {error: {detail: 'No permission'}},
    ));
    component.open();
    component.curlText.set("curl 'https://api.example.test/users'");
    component.parseInput();

    await component.importItems();

    expect(component.errorKey()).toBe('collection.transfer.importFailed');
    expect(component.partialImport()).toEqual({folders: 1, requests: 2});
    expect(component.errorMessage()).toBe('No permission');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Bereits gespeichert: 1 Ordner und 2 Anfragen');
    expect(fixture.nativeElement.textContent).toContain('No permission');
    expect(store.reloadWorkspaces).toHaveBeenCalledWith('collection-1');
    expect(component.isOpen()).toBe(true);
  });

  it('selects direct collection import for a native YAATA file', async () => {
    component.open();
    component.setSource('file');
    component.fileText.set(JSON.stringify({
      format: 'yaata.collection',
      version: 1,
      collection: {
        name: 'Native API',
        folders: [{name: 'Users', folders: [], requests: []}],
      },
    }));
    component.parseInput();
    fixture.detectChanges();

    expect(component.parsed()?.sourceFormat).toBe('yaata');
    expect(component.destination()).toBe('collection');
    expect(fixture.nativeElement.textContent).toContain('Ordnerstruktur direkt in die Collection übernehmen');

    await component.importItems();

    expect(transferService.importIntoCollection).toHaveBeenCalledWith(
      expect.objectContaining({sourceFormat: 'yaata'}),
      'collection-1',
      undefined,
      undefined,
      true,
    );
  });
});
