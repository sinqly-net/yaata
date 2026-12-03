import {Component, inject, viewChild} from '@angular/core';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {CollectionSelectComponent} from 'components/workspace/collection/collection-select/collection-select.component';
import {WorkspaceModal} from 'components/workspace-selection/workspace-modal/workspace-modal.component';
import {WorkspaceShareModal} from 'components/workspace-selection/workspace-share-modal/workspace-share-modal.component';
import {CollectionModalComponent} from 'components/workspace/collection/collection-modal/collection-modal.component';

@Component({
  selector: 'app-collection-selection',
  imports: [
    CollectionSelectComponent,
    WorkspaceModal,
    WorkspaceShareModal,
    CollectionModalComponent,
  ],
  templateUrl: './collection-selection.component.html',
  styleUrl: './collection-selection.component.scss',
})
export class CollectionSelection {
  protected readonly globalSelectionStore = inject(GlobalSelectionStore);
  private readonly workspaceModal = viewChild(WorkspaceModal);
  private readonly workspaceShareModal = viewChild(WorkspaceShareModal);
  private readonly collectionModal = viewChild(CollectionModalComponent);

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
}
