import {Component, computed, inject, OnDestroy, signal} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {CollectionTransferService, CollectionImportError} from 'services/collection-transfer.service';
import {Folder} from 'types/Folder';
import {UUID} from 'types/UUID';
import {parseCollectionImportJson, parseCurlImport, ParsedCollection, TransferItem} from 'utils/collection-transfer';
import {I18nPipe} from 'pipes/i18n.pipe';
import {ImportError, ImportParams} from 'utils/import-diagnostics';
import {WorkspaceCollaborationService} from 'services/workspace-collaboration.service';

interface FolderOption {
  id: UUID;
  name: string;
}

@Component({
  selector: 'app-collection-transfer-modal',
  imports: [FormsModule, I18nPipe],
  templateUrl: './collection-transfer-modal.component.html',
})
export class CollectionTransferModalComponent implements OnDestroy {
  private readonly globalSelectionStore = inject(GlobalSelectionStore);
  private readonly transferService = inject(CollectionTransferService);
  protected readonly collaboration = inject(WorkspaceCollaborationService);
  private lockedCollectionId: UUID | null = null;

  readonly isOpen = signal(false);
  readonly source = signal<'curl' | 'file'>('curl');
  readonly curlText = signal('');
  readonly fileName = signal('');
  readonly fileText = signal('');
  readonly parsed = signal<ParsedCollection | null>(null);
  readonly availableFolders = signal<FolderOption[]>([]);
  readonly destination = signal<'collection' | 'new' | 'existing'>('new');
  readonly targetFolderId = signal<UUID | null>(null);
  readonly newFolderName = signal('');
  readonly isLoading = signal(false);
  readonly errorMessage = signal<string | null>(null);
  readonly errorKey = signal<string | null>(null);
  readonly errorParams = signal<ImportParams>({});
  readonly partialImport = signal<{folders: number; requests: number} | null>(null);

  readonly requestCount = computed(() => this.countItems(this.parsed()?.items ?? [], 'request'));
  readonly folderCount = computed(() => this.countItems(this.parsed()?.items ?? [], 'folder'));

  ngOnDestroy(): void {
    this.releaseLock();
  }

  open(): void {
    const collection = this.globalSelectionStore.selectedCollection?.();
    if (!collection || !this.collaboration.canEdit('collection', collection.id)) return;
    this.releaseLock();
    this.lockedCollectionId = collection.id;
    this.collaboration.acquireLock('collection', collection.id);

    this.source.set('curl');
    this.curlText.set('');
    this.fileName.set('');
    this.fileText.set('');
    this.parsed.set(null);
    this.availableFolders.set(this.flattenFolders(collection.folders ?? []));
    this.destination.set('new');
    this.targetFolderId.set(this.availableFolders()[0]?.id ?? null);
    this.newFolderName.set('');
    this.errorMessage.set(null);
    this.errorKey.set(null);
    this.errorParams.set({});
    this.partialImport.set(null);
    this.isLoading.set(false);
    this.isOpen.set(true);
  }

  close(): void {
    if (this.isLoading()) return;
    this.releaseLock();
    this.isOpen.set(false);
  }

  isReadOnly(): boolean {
    return !this.collaboration.canEdit('collection', this.lockedCollectionId);
  }

  lockedBy(): string | null {
    const owner = this.collaboration.lockOwner('collection', this.lockedCollectionId);
    return owner && !owner.mine ? owner.userName : null;
  }

  setSource(source: 'curl' | 'file'): void {
    this.source.set(source);
    this.parsed.set(null);
    this.errorMessage.set(null);
    this.errorKey.set(null);
    this.errorParams.set({});
    this.partialImport.set(null);
  }

  async onFileSelected(event: Event): Promise<void> {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    this.fileName.set(file.name);
    this.parsed.set(null);
    this.errorMessage.set(null);
    this.errorKey.set(null);
    this.errorParams.set({});
    this.partialImport.set(null);
    try {
      this.fileText.set(await file.text());
    } catch {
      this.fileText.set('');
      this.errorKey.set('collection.transfer.readFileError');
    }
  }

  parseInput(): void {
    this.errorMessage.set(null);
    this.errorKey.set(null);
    this.errorParams.set({});
    this.partialImport.set(null);
    try {
      const parsed = this.source() === 'curl'
        ? parseCurlImport(this.curlText())
        : parseCollectionImportJson(this.fileText());
      this.parsed.set(parsed);
      this.newFolderName.set(parsed.name);
      this.destination.set(parsed.sourceFormat === 'yaata' ? 'collection' : 'new');
    } catch (error) {
      this.parsed.set(null);
      if (error instanceof ImportError) {
        this.errorKey.set(error.key);
        this.errorParams.set(error.params);
      } else if (error instanceof Error) this.errorMessage.set(error.message);
      else this.errorKey.set('collection.transfer.parseError');
    }
  }

  async importItems(): Promise<void> {
    if (this.isReadOnly()) return;
    const parsed = this.parsed();
    const collectionId = this.globalSelectionStore.selectedCollection?.()?.id;
    if (!parsed || !collectionId) return;
    this.errorMessage.set(null);
    this.errorKey.set(null);
    this.errorParams.set({});
    this.partialImport.set(null);
    if (this.destination() === 'existing' && !this.targetFolderId()) {
      this.errorKey.set('collection.common.selectTargetFolder');
      return;
    }
    if (this.destination() === 'new' && !this.newFolderName().trim()) {
      this.errorKey.set('collection.transfer.folderNameRequired');
      return;
    }

    this.isLoading.set(true);
    this.errorMessage.set(null);
    try {
      await this.transferService.importIntoCollection(
        parsed,
        collectionId,
        this.destination() === 'existing' ? this.targetFolderId() ?? undefined : undefined,
        this.destination() === 'new' ? this.newFolderName() : undefined,
        this.destination() === 'collection',
      );
      this.globalSelectionStore.reloadWorkspaces(collectionId);
      this.releaseLock();
      this.isOpen.set(false);
    } catch (error) {
      this.globalSelectionStore.reloadWorkspaces(collectionId);
      const completed = error instanceof CollectionImportError ? error.completed : {folders: 0, requests: 0};
      const originalError = error instanceof CollectionImportError ? error.originalError : error;
      const response = originalError as {status?: number; error?: {detail?: string}; message?: string} | null;
      const detail = (typeof response?.error?.detail === 'string' ? response.error.detail : null) ?? response?.message;
      this.errorKey.set(response?.status === 423 ? 'collection.collaboration.writeConflict' : 'collection.transfer.importFailed');
      this.partialImport.set(completed.folders || completed.requests ? completed : null);
      this.errorMessage.set(detail ?? null);
    } finally {
      this.isLoading.set(false);
    }
  }

  private flattenFolders(folders: Folder[], parent = ''): FolderOption[] {
    return folders.flatMap(folder => {
      const name = parent ? `${parent} / ${folder.name}` : folder.name;
      return [{id: folder.id, name}, ...this.flattenFolders(folder.folders ?? [], name)];
    });
  }

  private releaseLock(): void {
    this.collaboration.releaseLock('collection', this.lockedCollectionId);
    this.lockedCollectionId = null;
  }

  private countItems(items: TransferItem[], type: TransferItem['type']): number {
    return items.reduce((count, item) => count + (item.type === type ? 1 : 0)
      + (item.type === 'folder' ? this.countItems(item.items, type) : 0), 0);
  }
}
