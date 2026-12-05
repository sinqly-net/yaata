import {ComponentFixture, TestBed} from '@angular/core/testing';
import {By} from '@angular/platform-browser';
import {signal} from '@angular/core';
import {Router} from '@angular/router';
import {of} from 'rxjs';
import {CollectionSelection} from './collection-selection.component';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {WorkspaceService} from 'services/workspace';
import {WorkspaceModal} from 'components/workspace-selection/workspace-modal/workspace-modal.component';
import {WorkspaceShareModal} from 'components/workspace-selection/workspace-share-modal/workspace-share-modal.component';
import {CollectionService} from 'services/collection.service';
import {CollectionModalComponent} from './collection-modal/collection-modal.component';
import {CollectionEnvironmentModalComponent} from './collection-environment-modal/collection-environment-modal.component';
import {EnvironmentSelectionService} from 'services/environment-selection.service';
import {Observable} from 'rxjs';
import {CollectionEnvironment} from 'types/CollectionEnvironment';
import {Auth} from 'services/auth';
import {throwError} from 'rxjs';

describe('CollectionSelection', () => {
  let component: CollectionSelection;
  let fixture: ComponentFixture<CollectionSelection>;

  const workspace = {
    id: 'ws-1',
    name: 'Test Workspace',
    created_by: 'owner-1',
    collections: [{id: 'col-1', name: 'Users', folders: []}],
  };
  const mockGlobalStore = {
    selectedWorkspace: signal({id: 'access-1', permissions: 'write', workspace}),
    selectedCollection: signal(workspace.collections[0]),
    selectCollection: vi.fn((id: string) => workspace.collections.find(collection => collection.id === id)),
    removeWorkspace: vi.fn(),
  };
  const mockWorkspaceService = {
    getWorkspaceAccess: vi.fn(() => of([])),
    updateWorkspace: vi.fn(() => of(workspace)),
    shareWorkspace: vi.fn(() => of({})),
    revokeWorkspaceAccess: vi.fn(() => of({})),
    deleteWorkspace: vi.fn(() => of({message: 'deleted'})),
    leaveWorkspace: vi.fn(() => of({message: 'left'})),
  };
  const mockAuth = {currentUser: {id: 'member-1'}};
  const mockCollectionService = {
    createCollection: vi.fn(),
    getEnvironments: vi.fn((_id: string): Observable<{environments: CollectionEnvironment[]}> => of({environments: []})),
    updateEnvironments: vi.fn(() => of({environments: []})),
  };

  beforeEach(async () => {
    mockAuth.currentUser.id = 'member-1';
    mockGlobalStore.selectedWorkspace.set({id: 'access-1', permissions: 'write', workspace});
    mockGlobalStore.selectedCollection.set(workspace.collections[0]);
    mockGlobalStore.removeWorkspace.mockClear();
    mockWorkspaceService.deleteWorkspace.mockClear().mockReturnValue(of({message: 'deleted'}));
    mockWorkspaceService.leaveWorkspace.mockClear().mockReturnValue(of({message: 'left'}));
    mockCollectionService.getEnvironments.mockReset().mockReturnValue(of({environments: []}));
    await TestBed.configureTestingModule({
      imports: [CollectionSelection],
      providers: [
        {provide: GlobalSelectionStore, useValue: mockGlobalStore},
        {provide: WorkspaceService, useValue: mockWorkspaceService},
        {provide: Auth, useValue: mockAuth},
        {provide: CollectionService, useValue: mockCollectionService},
        {provide: Router, useValue: {navigate: vi.fn()}},
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(CollectionSelection);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should open the rename modal from the taskbar', () => {
    const button = fixture.nativeElement.querySelector('[aria-label="Workspace umbenennen"]') as HTMLButtonElement;
    button.click();
    fixture.detectChanges();

    const modal = fixture.debugElement.query(By.directive(WorkspaceModal)).componentInstance as WorkspaceModal;
    expect(modal.isOpen()).toBe(true);
    expect(modal.mode()).toBe('edit');
    expect(modal.nameInput()).toBe('Test Workspace');
  });

  it('should open the share modal from a button labeled with its icon and Teilen', () => {
    const button = fixture.nativeElement.querySelector('[aria-label="Workspace teilen"]') as HTMLButtonElement;
    expect(button.textContent).toContain('Teilen');
    expect(button.textContent).not.toContain('Workspace teilen');

    button.click();
    fixture.detectChanges();

    const modal = fixture.debugElement.query(By.directive(WorkspaceShareModal)).componentInstance as WorkspaceShareModal;
    expect(modal.isOpen()).toBe(true);
    expect(modal.currentWorkspace?.id).toBe('ws-1');
  });

  it('should keep workspace actions available when there are no collections', () => {
    mockGlobalStore.selectedWorkspace.set({id: 'access-1', permissions: 'write', workspace: {...workspace, collections: []}});
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[aria-label="Workspace umbenennen"]')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('[aria-label="Workspace teilen"]')).toBeTruthy();
    expect(fixture.nativeElement.textContent).toContain('Keine Collections');
    const button = fixture.nativeElement.querySelector('[aria-label="Neue Collection erstellen"]') as HTMLButtonElement;
    button.click();
    fixture.detectChanges();
    const modal = fixture.debugElement.query(By.directive(CollectionModalComponent)).componentInstance as CollectionModalComponent;
    expect(modal.isOpen()).toBe(true);
    expect(fixture.nativeElement.querySelector('[role="dialog"]')).toBeTruthy();
  });

  it('should select a collection environment and open its manager', () => {
    const environment = {id: 'env-1', name: 'Development', variables: {HOST: 'dev.example.test'}};
    mockCollectionService.getEnvironments.mockReturnValue(of({environments: [environment]}));
    mockGlobalStore.selectedCollection.set({...workspace.collections[0]} as any);
    fixture.detectChanges();

    const select = fixture.nativeElement.querySelector('[aria-label="Environment auswählen"]') as HTMLSelectElement;
    select.value = environment.id;
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(TestBed.inject(EnvironmentSelectionService).selectedEnvironmentId()).toBe(environment.id);

    (fixture.nativeElement.querySelector('[aria-label="Environments verwalten"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    const modal = fixture.debugElement.query(By.directive(CollectionEnvironmentModalComponent)).componentInstance as CollectionEnvironmentModalComponent;
    expect(modal.isOpen()).toBe(true);
    expect(modal.environments()[0].variables[0]).toEqual({key: 'HOST', value: 'dev.example.test'});
  });

  it('lets a read/write member leave and removes the workspace after confirmation', () => {
    const leaveButton = fixture.nativeElement.querySelector('[aria-label="Workspace verlassen"]') as HTMLButtonElement;
    expect(leaveButton).toBeTruthy();
    expect(fixture.nativeElement.querySelector('[aria-label="Workspace löschen"]')).toBeNull();

    leaveButton.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="dialog"]').textContent).toContain('Workspace verlassen?');

    const confirmButton = Array.from(fixture.nativeElement.querySelectorAll('[role="dialog"] button') as NodeListOf<HTMLButtonElement>)
      .find(button => button.textContent?.includes('Verlassen'))!;
    confirmButton.click();
    fixture.detectChanges();

    expect(mockWorkspaceService.leaveWorkspace).toHaveBeenCalledWith('ws-1');
    expect(mockGlobalStore.removeWorkspace).toHaveBeenCalledWith('ws-1');
    expect(fixture.nativeElement.querySelector('[role="dialog"]')).toBeNull();
  });

  it('lets an admin delete and confirms that action explicitly', () => {
    mockGlobalStore.selectedWorkspace.set({id: 'access-1', permissions: 'admin', workspace: {...workspace, created_by: 'owner-1'}});
    fixture.detectChanges();

    const deleteButton = fixture.nativeElement.querySelector('[aria-label="Workspace löschen"]') as HTMLButtonElement;
    expect(deleteButton).toBeTruthy();
    expect(fixture.nativeElement.querySelector('[aria-label="Workspace verlassen"]')).toBeNull();
    deleteButton.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="dialog"]').textContent).toContain('Workspace löschen?');

    const confirmButton = Array.from(fixture.nativeElement.querySelectorAll('[role="dialog"] button') as NodeListOf<HTMLButtonElement>)
      .find(button => button.textContent?.includes('Löschen'))!;
    confirmButton.click();
    fixture.detectChanges();

    expect(mockWorkspaceService.deleteWorkspace).toHaveBeenCalledWith('ws-1');
    expect(mockGlobalStore.removeWorkspace).toHaveBeenCalledWith('ws-1');
  });

  it('lets the workspace creator delete it even when their access role is write', () => {
    mockAuth.currentUser.id = 'owner-1';
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[aria-label="Workspace löschen"]')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('[aria-label="Workspace verlassen"]')).toBeNull();
  });

  it('shows an error and keeps the workspace selected when the leave request fails', () => {
    mockWorkspaceService.leaveWorkspace.mockReturnValue(throwError(() => new Error('failed')));
    fixture.nativeElement.querySelector('[aria-label="Workspace verlassen"]').click();
    fixture.detectChanges();
    const confirmButton = Array.from(fixture.nativeElement.querySelectorAll('[role="dialog"] button') as NodeListOf<HTMLButtonElement>)
      .find(button => button.textContent?.includes('Verlassen'))!;
    confirmButton.click();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain('Workspace konnte nicht verlassen werden');
    expect(mockGlobalStore.removeWorkspace).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('[role="dialog"]')).toBeTruthy();
  });
});