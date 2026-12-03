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

describe('CollectionSelection', () => {
  let component: CollectionSelection;
  let fixture: ComponentFixture<CollectionSelection>;

  const workspace = {
    id: 'ws-1',
    name: 'Test Workspace',
    collections: [{id: 'col-1', name: 'Users', folders: []}],
  };
  const mockGlobalStore = {
    selectedWorkspace: signal({id: 'access-1', workspace}),
    selectedCollection: signal(workspace.collections[0]),
    selectCollection: vi.fn((id: string) => workspace.collections.find(collection => collection.id === id)),
  };
  const mockWorkspaceService = {
    getWorkspaceAccess: vi.fn(() => of([])),
    updateWorkspace: vi.fn(() => of(workspace)),
    shareWorkspace: vi.fn(() => of({})),
    revokeWorkspaceAccess: vi.fn(() => of({})),
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [CollectionSelection],
      providers: [
        {provide: GlobalSelectionStore, useValue: mockGlobalStore},
        {provide: WorkspaceService, useValue: mockWorkspaceService},
        {provide: CollectionService, useValue: {createCollection: vi.fn()}},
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
    mockGlobalStore.selectedWorkspace.set({id: 'access-1', workspace: {...workspace, collections: []}});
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
});