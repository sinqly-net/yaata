import {Component, effect, inject, untracked, viewChild} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {CollectionSelectComponent} from 'components/workspace/collection/collection-select/collection-select.component';
import {WorkspaceModal} from 'components/workspace-selection/workspace-modal/workspace-modal.component';
import {WorkspaceShareModal} from 'components/workspace-selection/workspace-share-modal/workspace-share-modal.component';
import {CollectionModalComponent} from 'components/workspace/collection/collection-modal/collection-modal.component';
import {CollectionEnvironmentModalComponent} from 'components/workspace/collection/collection-environment-modal/collection-environment-modal.component';
import {EnvironmentSelectionService} from 'services/environment-selection.service';
import {I18nPipe} from 'pipes/i18n.pipe';

@Component({
  selector: 'app-collection-selection',
  imports: [
    FormsModule,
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

  selectEnvironment(environmentId: string) {
    this.environmentSelection.selectEnvironment(environmentId || null);
  }
}
