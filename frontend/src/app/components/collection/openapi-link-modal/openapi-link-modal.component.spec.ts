import {ComponentFixture, TestBed} from '@angular/core/testing';
import {of, throwError} from 'rxjs';
import {FolderService} from 'services/folder.service';
import {LanguageService} from 'services/language.service';
import {Folder} from 'types/Folder';
import {UUID} from 'types/UUID';
import {OpenApiLinkModalComponent} from './openapi-link-modal.component';
import {ImportError} from 'utils/import-diagnostics';
import {signal} from '@angular/core';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {WorkspaceCollaborationService} from 'services/workspace-collaboration.service';

describe('OpenApiLinkModalComponent', () => {
  let fixture: ComponentFixture<OpenApiLinkModalComponent>;
  let component: OpenApiLinkModalComponent;
  let folderService: FolderService;

  const folder: Folder = {
    id: 'folder-1' as UUID,
    name: 'API',
    folders: [],
    requests: [],
    created_at: new Date(),
    updated_at: new Date(),
  };
  const collaboration = {
    status: signal('connected'),
    canEdit: vi.fn(() => true),
    acquireLock: vi.fn(),
    releaseLock: vi.fn(),
    lockOwner: vi.fn(() => undefined),
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [OpenApiLinkModalComponent],
      providers: [
        FolderService,
        {provide: GlobalSelectionStore, useValue: {selectedCollection: signal({id: 'collection-1'})}},
        {provide: WorkspaceCollaborationService, useValue: collaboration},
      ],
    }).compileComponents();
    folderService = TestBed.inject(FolderService);
    fixture = TestBed.createComponent(OpenApiLinkModalComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('stores a valid OpenAPI URL on the selected folder', async () => {
    const linked = {...folder, openapi_url: 'https://api.example.test/openapi.json'};
    vi.spyOn(folderService, 'linkOpenApi').mockReturnValue(of(linked));
    component.openForFolder(folder);
    component.url.set(linked.openapi_url);
    let changed = false;
    component.changed.subscribe(() => changed = true);

    await component.saveLink();

    expect(folderService.linkOpenApi).toHaveBeenCalledWith(folder.id, linked.openapi_url);
    expect(component.folder()).toBe(linked);
    expect(component.statusKey()).toBe('collection.openapi.linked');
    expect(changed).toBe(true);
  });

  it('rejects invalid URLs before calling the service', async () => {
    const linkSpy = vi.spyOn(folderService, 'linkOpenApi');
    component.openForFolder(folder);
    component.url.set('javascript:alert(1)');

    await component.saveLink();

    expect(linkSpy).not.toHaveBeenCalled();
    expect(component.errorKey()).toBe('collection.openapi.invalidUrl');
  });

  it('synchronizes a linked folder and reports counts', async () => {
    const linked = {...folder, openapi_url: 'https://api.example.test/openapi.json'};
    vi.spyOn(folderService, 'syncOpenApi').mockResolvedValue({created: 2, updated: 1, unchanged: 3});
    component.openForFolder(linked);

    await component.synchronize();

    expect(folderService.syncOpenApi).toHaveBeenCalledWith(folder.id, linked.openapi_url);
    expect(component.statusKey()).toBe('collection.openapi.report');
    expect(component.syncReport()).toEqual({created: 2, updated: 1, unchanged: 3});

    const language = TestBed.inject(LanguageService);
    language.setLanguage('de');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('2 neu, 1 aktualisiert, 3 unverändert');
    language.setLanguage('en');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('2 new, 1 updated, 3 unchanged');
    language.setLanguage('de');
  });

  it('unlinks without deleting folders or requests', async () => {
    const linked = {...folder, openapi_url: 'https://api.example.test/openapi.json'};
    const unlinked = {...linked, openapi_url: null};
    vi.spyOn(folderService, 'unlinkOpenApi').mockReturnValue(of(unlinked));
    component.openForFolder(linked);

    await component.unlink();

    expect(folderService.unlinkOpenApi).toHaveBeenCalledWith(folder.id);
    expect(component.folder()).toBe(unlinked);
    expect(component.statusKey()).toBe('collection.openapi.unlinked');
  });

  it('translates parser errors without changing server messages', async () => {
    const linked = {...folder, openapi_url: 'https://api.example.test/openapi.json'};
    vi.spyOn(folderService, 'syncOpenApi').mockRejectedValue(new ImportError('import.errors.invalidJson'));
    component.openForFolder(linked);
    await component.synchronize();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('kein gültiges JSON');
    TestBed.inject(LanguageService).setLanguage('en');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('valid JSON');
    TestBed.inject(LanguageService).setLanguage('de');
  });

  it('preserves external errors and uses a key only for its own fallback', async () => {
    component.openForFolder(folder);
    component.url.set('https://api.example.test/openapi.json');
    vi.spyOn(folderService, 'linkOpenApi')
      .mockReturnValueOnce(throwError(() => ({error: {detail: 'External detail'}})))
      .mockReturnValueOnce(throwError(() => ({})));

    await component.saveLink();
    expect(component.errorMessage()).toBe('External detail');
    expect(component.errorKey()).toBeNull();

    await component.saveLink();
    expect(component.errorMessage()).toBeNull();
    expect(component.errorKey()).toBe('collection.openapi.saveError');
  });
});