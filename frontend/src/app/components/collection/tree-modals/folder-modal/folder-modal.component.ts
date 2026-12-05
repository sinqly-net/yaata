import {Component, inject, OnDestroy, output, signal} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {FolderService} from 'services/folder.service';
import {UUID} from 'types/UUID';
import {Folder} from 'types/Folder';
import {I18nPipe} from 'pipes/i18n.pipe';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {CollaborationResourceType, WorkspaceCollaborationService} from 'services/workspace-collaboration.service';

@Component({
  selector: 'app-folder-modal',
  imports: [FormsModule, I18nPipe],
  templateUrl: './folder-modal.component.html',
  styleUrl: './folder-modal.component.scss',
})
export class FolderModalComponent implements OnDestroy {
  private readonly folderService = inject(FolderService);
  private readonly selectionStore = inject(GlobalSelectionStore);
  protected readonly collaboration = inject(WorkspaceCollaborationService);

  isOpen = signal<boolean>(false);
  mode = signal<'create' | 'rename'>('create');
  folderId = signal<UUID | null>(null);
  collectionId = signal<UUID | null>(null);
  parentId = signal<UUID | null>(null);
  parentName = signal<string | null>(null);

  name = signal<string>('');
  isLoading = signal<boolean>(false);
  errorMessage = signal<string | null>(null);
  errorKey = signal<string | null>(null);
  private lockedResources: Array<{type: CollaborationResourceType; id: UUID}> = [];

  saved = output<Folder>();

  ngOnDestroy(): void {
    this.releaseLocks();
  }

  openCreate(collectionId: UUID, parentFolder?: Folder) {
    this.releaseLocks();
    this.lockedResources = [
      ...(parentFolder ? [{type: 'folder' as const, id: parentFolder.id}] : []),
      {type: 'collection', id: collectionId},
    ];
    for (const resource of this.lockedResources) this.collaboration.acquireLock(resource.type, resource.id);
    this.mode.set('create');
    this.folderId.set(null);
    this.collectionId.set(collectionId);
    this.parentId.set(parentFolder?.id ?? null);
    this.parentName.set(parentFolder?.name ?? null);
    this.name.set('');
    this.errorMessage.set(null);
    this.errorKey.set(null);
    this.isLoading.set(false);
    this.isOpen.set(true);
  }

  openRename(folder: Folder) {
    this.releaseLocks();
    const collectionId = this.selectionStore.selectedCollection?.()?.id;
    this.lockedResources = [
      {type: 'folder', id: folder.id},
      ...(collectionId ? [{type: 'collection' as const, id: collectionId}] : []),
    ];
    for (const resource of this.lockedResources) this.collaboration.acquireLock(resource.type, resource.id);
    this.mode.set('rename');
    this.folderId.set(folder.id);
    this.collectionId.set(null);
    this.parentId.set(null);
    this.parentName.set(null);
    this.name.set(folder.name);
    this.errorMessage.set(null);
    this.errorKey.set(null);
    this.isLoading.set(false);
    this.isOpen.set(true);
  }

  close() {
    this.releaseLocks();
    this.isOpen.set(false);
    this.errorMessage.set(null);
    this.errorKey.set(null);
    this.isLoading.set(false);
  }

  isReadOnly(): boolean {
    return this.lockedResources.some(resource => !this.collaboration.canEdit(resource.type, resource.id));
  }

  lockedBy(): string | null {
    for (const resource of this.lockedResources) {
      const owner = this.collaboration.lockOwner(resource.type, resource.id);
      if (owner && !owner.mine) return owner.userName;
    }
    return null;
  }

  private releaseLocks(): void {
    for (const resource of this.lockedResources) this.collaboration.releaseLock(resource.type, resource.id);
    this.lockedResources = [];
  }

  onSubmit() {
    if (this.isReadOnly()) return;
    const trimmedName = this.name().trim();
    this.errorMessage.set(null);
    this.errorKey.set(null);
    if (!trimmedName) {
      this.errorKey.set('collection.folder.nameRequired');
      return;
    }

    this.isLoading.set(true);
    this.errorMessage.set(null);

    if (this.mode() === 'create') {
      const payload: { name: string; collection_id?: UUID; parent_id?: UUID } = {
        name: trimmedName,
      };
      if (this.parentId()) {
        payload.parent_id = this.parentId()!;
      } else if (this.collectionId()) {
        payload.collection_id = this.collectionId()!;
      }

      this.folderService.createFolder(payload).subscribe({
        next: (created) => {
          this.isLoading.set(false);
          this.saved.emit(created);
          this.close();
        },
        error: (err) => {
          this.isLoading.set(false);
          if (err?.status === 423) this.errorKey.set('collection.collaboration.writeConflict');
          else if (typeof err?.error?.detail === 'string') this.errorMessage.set(err.error.detail);
          else this.errorKey.set('collection.folder.createError');
        }
      });
    } else {
      const id = this.folderId();
      if (!id) return;

      this.folderService.updateFolder(id, { name: trimmedName }).subscribe({
        next: (updated) => {
          this.isLoading.set(false);
          this.saved.emit(updated);
          this.close();
        },
        error: (err) => {
          this.isLoading.set(false);
          if (err?.status === 423) this.errorKey.set('collection.collaboration.writeConflict');
          else if (typeof err?.error?.detail === 'string') this.errorMessage.set(err.error.detail);
          else this.errorKey.set('collection.folder.renameError');
        }
      });
    }
  }
}
