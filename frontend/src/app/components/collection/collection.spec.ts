import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Collection } from './collection';
import { GlobalSelectionStore } from 'stores/global-selection-store';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { ActivatedRoute } from '@angular/router';
import { of } from 'rxjs';
import { signal } from '@angular/core';
import { WorkspaceCollaborationService } from 'services/workspace-collaboration.service';

describe('Collection', () => {
  let component: Collection;
  let fixture: ComponentFixture<Collection>;

  const mockGlobalSelectionStore = {
    selectedCollection: signal({
      id: 'col-1',
      name: 'Test Collection',
      folders: [
        {
          id: 'f-1',
          name: 'Main Folder',
          folders: [],
          requests: [],
          created_at: new Date(),
          updated_at: new Date()
        }
      ],
      created_at: new Date(),
      updated_at: new Date()
    }),
    selectedWorkspace: signal({
      id: 'ws-access-1',
      workspace: {
        id: 'ws-1',
        name: 'Test Workspace',
        collections: []
      }
    }),
    selectCollection: () => ({ id: 'col-1' }),
    reloadWorkspaces: vi.fn(),
  };
  const mockCollaboration = {
    status: signal('connected'),
    canEdit: vi.fn(() => true),
    acquireLock: vi.fn(),
    releaseLock: vi.fn(),
    lockOwner: vi.fn(() => undefined),
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Collection],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: ActivatedRoute,
          useValue: {
            params: of({ collection_id: 'col-1' })
          }
        },
        {
          provide: GlobalSelectionStore,
          useValue: mockGlobalSelectionStore
        },
        {provide: WorkspaceCollaborationService, useValue: mockCollaboration},
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(Collection);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create and have sidebar open by default', () => {
    expect(component).toBeTruthy();
    expect(component.isSidebarOpen()).toBe(true);

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.textContent).toContain('Ordner & Anfragen');
  });

  it('should toggle sidebar when toggleSidebar is called', () => {
    expect(component.isSidebarOpen()).toBe(true);
    component.toggleSidebar();
    fixture.detectChanges();
    expect(component.isSidebarOpen()).toBe(false);

    component.toggleSidebar();
    fixture.detectChanges();
    expect(component.isSidebarOpen()).toBe(true);
  });

  it('should open request modal when openNewRequestModal is called', () => {
    const modalSpy = vi.spyOn(component.requestModal()!, 'openCreate');
    component.openNewRequestModal();
    expect(modalSpy).toHaveBeenCalledWith('f-1', [{ id: 'f-1', name: 'Main Folder' }]);
  });

  it('should open folder modal when openNewFolderModal is called', () => {
    const modalSpy = vi.spyOn(component.folderModal()!, 'openCreate');
    component.openNewFolderModal();
    expect(modalSpy).toHaveBeenCalledWith('col-1', undefined);
  });

  it('shows the collection actions in the menu and opens the import modal', () => {
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('[role="menu"]')).toBeNull();
    compiled.querySelector('[aria-label="Collection-Aktionen öffnen"]')?.dispatchEvent(new MouseEvent('click', {bubbles: true}));
    fixture.detectChanges();

    const menuItems = Array.from(compiled.querySelectorAll('[role="menuitem"]'));
    expect(menuItems.map(item => item.textContent?.trim().replace(/\s+/g, ' '))).toEqual([
      'Anfragen importieren',
      'Collection exportierenKann Zugangsdaten enthalten',
      'Neue Anfrage',
      'Neuer Ordner',
    ]);
    expect(compiled.querySelector('[aria-label="Collection exportieren"]')).toBeNull();

    const importButton = menuItems[0] as HTMLButtonElement;
    importButton.click();
    fixture.detectChanges();

    expect(component.isActionsMenuOpen()).toBe(false);
    expect(compiled.querySelector('[role="dialog"]')?.textContent).toContain('Anfragen importieren');
  });

  it('closes the actions menu on Escape and outside click', () => {
    const compiled = fixture.nativeElement as HTMLElement;
    component.toggleActionsMenu();
    fixture.detectChanges();
    expect(component.isActionsMenuOpen()).toBe(true);

    document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
    fixture.detectChanges();
    expect(component.isActionsMenuOpen()).toBe(false);

    component.toggleActionsMenu();
    fixture.detectChanges();
    document.body.dispatchEvent(new MouseEvent('click', {bubbles: true}));
    fixture.detectChanges();
    expect(component.isActionsMenuOpen()).toBe(false);
    expect(compiled.querySelector('[role="menu"]')).toBeNull();
  });

  it('runs export and opens the create modals from their menu actions', () => {
    const exportSpy = vi.spyOn(component, 'exportCollection');
    const requestModalSpy = vi.spyOn(component.requestModal()!, 'openCreate');
    const folderModalSpy = vi.spyOn(component.folderModal()!, 'openCreate');

    component.toggleActionsMenu();
    fixture.detectChanges();
    (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[1].click();
    expect(exportSpy).toHaveBeenCalled();
    expect(component.isActionsMenuOpen()).toBe(false);

    component.toggleActionsMenu();
    fixture.detectChanges();
    (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[2].click();
    expect(requestModalSpy).toHaveBeenCalledWith('f-1', [{id: 'f-1', name: 'Main Folder'}]);

    component.toggleActionsMenu();
    fixture.detectChanges();
    (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[3].click();
    expect(folderModalSpy).toHaveBeenCalledWith('col-1', undefined);
  });
});
