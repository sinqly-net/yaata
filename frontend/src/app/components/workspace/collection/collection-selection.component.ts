import {Component, effect, inject, signal, untracked, viewChild} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {RouterLink} from '@angular/router';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {CollectionSelectComponent} from 'components/workspace/collection/collection-select/collection-select.component';
import {WorkspaceModal} from 'components/workspace-selection/workspace-modal/workspace-modal.component';
import {WorkspaceShareModal} from 'components/workspace-selection/workspace-share-modal/workspace-share-modal.component';
import {CollectionModalComponent} from 'components/workspace/collection/collection-modal/collection-modal.component';
import {CollectionEnvironmentModalComponent} from 'components/workspace/collection/collection-environment-modal/collection-environment-modal.component';
import {EnvironmentSelectionService} from 'services/environment-selection.service';
import {I18nPipe} from 'pipes/i18n.pipe';
import {Auth} from 'services/auth';
import {WorkspaceService} from 'services/workspace';
import {WorkspaceAccess} from 'types/WorkspaceAccess';

@Component({
  selector: 'app-collection-selection',
  imports: [
    FormsModule,
    RouterLink,
    CollectionSelectComponent,
    WorkspaceModal,
    WorkspaceShareModal,
    CollectionModalComponent,
    CollectionEnvironmentModalComponent,
    I18nPipe,
  ],
  templateUrl: './collection-selection.component.html',
  styleUrl: './collection-selection.component.scss',
})
export class CollectionSelection {
  protected readonly globalSelectionStore = inject(GlobalSelectionStore);
  protected readonly environmentSelection = inject(EnvironmentSelectionService);
  protected readonly isRemovingWorkspace = signal(false);
  protected readonly isWorkspaceRemovalOpen = signal(false);
  protected readonly workspaceRemovalAction = signal<'delete' | 'leave' | null>(null);
  protected readonly workspaceRemovalError = signal<string | null>(null);
  protected readonly workspaceToRemove = signal<WorkspaceAccess | null>(null);
  private readonly workspaceService = inject(WorkspaceService);
  private readonly auth = inject(Auth);
  private readonly workspaceModal = viewChild(WorkspaceModal);
  private readonly workspaceShareModal = viewChild(WorkspaceShareModal);
  private readonly collectionModal = viewChild(CollectionModalComponent);
  private readonly environmentModal = viewChild(CollectionEnvironmentModalComponent);

  constructor() {
    effect(() => {
      const collection = this.globalSelectionStore.selectedCollection?.();
      untracked(() => this.environmentSelection.selectCollection(collection?.id ?? null));
    });
  }

  openCreateCollection() {
    const workspaceId = this.globalSelectionStore.selectedWorkspace?.()?.workspace.id;
    if (workspaceId) this.collectionModal()?.openCreate(workspaceId);
  }

  openRenameWorkspace() {
    const workspace = this.globalSelectionStore.selectedWorkspace?.()?.workspace;
    if (workspace) this.workspaceModal()?.openEdit(workspace);
  }

  openShareWorkspace() {
    this.workspaceShareModal()?.open();
  }

  openEnvironmentManager() {
    this.environmentModal()?.open();
  }

  canDeleteWorkspace(): boolean {
    const access = this.globalSelectionStore.selectedWorkspace?.();
    return !!access && (
      access.permissions === 'admin'
      || access.workspace.created_by === this.auth.currentUser?.id
    );
  }

  canLeaveWorkspace(): boolean {
    const permissions = this.globalSelectionStore.selectedWorkspace?.()?.permissions;
    return permissions === 'read' || permissions === 'write';
  }

  openWorkspaceRemoval() {
    const access = this.globalSelectionStore.selectedWorkspace?.();
    if (!access) return;
    const action = this.canDeleteWorkspace() ? 'delete' : this.canLeaveWorkspace() ? 'leave' : null;
    if (!action) return;
    this.workspaceToRemove.set(access);
    this.workspaceRemovalAction.set(action);
    this.workspaceRemovalError.set(null);
    this.isRemovingWorkspace.set(false);
    this.isWorkspaceRemovalOpen.set(true);
  }

  closeWorkspaceRemoval() {
    if (this.isRemovingWorkspace()) return;
    this.isWorkspaceRemovalOpen.set(false);
    this.workspaceRemovalError.set(null);
  }

  confirmWorkspaceRemoval() {
    const access = this.workspaceToRemove();
    const action = this.workspaceRemovalAction();
    if (!access || !action || this.isRemovingWorkspace()) return;

    this.isRemovingWorkspace.set(true);
    this.workspaceRemovalError.set(null);
    const request = action === 'delete'
      ? this.workspaceService.deleteWorkspace(access.workspace.id)
      : this.workspaceService.leaveWorkspace(access.workspace.id);
    request.subscribe({
      next: () => {
        this.isRemovingWorkspace.set(false);
        this.isWorkspaceRemovalOpen.set(false);
        this.globalSelectionStore.removeWorkspace(access.workspace.id);
      },
      error: () => {
        this.isRemovingWorkspace.set(false);
        this.workspaceRemovalError.set(action === 'delete'
          ? 'workspace.removal.deleteError'
          : 'workspace.removal.leaveError');
      },
    });
  }

  selectEnvironment(environmentId: string) {
    this.environmentSelection.selectEnvironment(environmentId || null);
  }
}
