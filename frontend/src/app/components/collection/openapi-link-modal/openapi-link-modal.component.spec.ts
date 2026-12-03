import {ComponentFixture, TestBed} from '@angular/core/testing';
import {of} from 'rxjs';
import {FolderService} from 'services/folder.service';
import {Folder} from 'types/Folder';
import {UUID} from 'types/UUID';
import {OpenApiLinkModalComponent} from './openapi-link-modal.component';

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

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [OpenApiLinkModalComponent],
      providers: [FolderService],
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
    expect(component.statusMessage()).toContain('verknüpft');
    expect(changed).toBe(true);
  });

  it('rejects invalid URLs before calling the service', async () => {
    const linkSpy = vi.spyOn(folderService, 'linkOpenApi');
    component.openForFolder(folder);
    component.url.set('javascript:alert(1)');

    await component.saveLink();

    expect(linkSpy).not.toHaveBeenCalled();
    expect(component.errorMessage()).toContain('gültige HTTP- oder HTTPS-URL');
  });

  it('synchronizes a linked folder and reports counts', async () => {
    const linked = {...folder, openapi_url: 'https://api.example.test/openapi.json'};
    vi.spyOn(folderService, 'syncOpenApi').mockResolvedValue({created: 2, updated: 1, unchanged: 3});
    component.openForFolder(linked);

    await component.synchronize();

    expect(folderService.syncOpenApi).toHaveBeenCalledWith(folder.id, linked.openapi_url);
    expect(component.statusMessage()).toContain('2 neu, 1 aktualisiert, 3 unverändert');
  });

  it('unlinks without deleting folders or requests', async () => {
    const linked = {...folder, openapi_url: 'https://api.example.test/openapi.json'};
    const unlinked = {...linked, openapi_url: null};
    vi.spyOn(folderService, 'unlinkOpenApi').mockReturnValue(of(unlinked));
    component.openForFolder(linked);

    await component.unlink();

    expect(folderService.unlinkOpenApi).toHaveBeenCalledWith(folder.id);
    expect(component.folder()).toBe(unlinked);
    expect(component.statusMessage()).toContain('nicht gelöscht');
  });
});