import {Component, computed, inject, signal} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {CollectionTransferService, CollectionImportError} from 'services/collection-transfer.service';
import {Folder} from 'types/Folder';
import {UUID} from 'types/UUID';
import {parseCollectionImportJson, parseCurlImport, ParsedCollection, TransferItem} from 'utils/collection-transfer';

interface FolderOption {
  id: UUID;
  name: string;
}

@Component({
  selector: 'app-collection-transfer-modal',
  imports: [FormsModule],
  templateUrl: './collection-transfer-modal.component.html',
})
export class CollectionTransferModalComponent {
  private readonly globalSelectionStore = inject(GlobalSelectionStore);
  private readonly transferService = inject(CollectionTransferService);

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

  readonly requestCount = computed(() => this.countItems(this.parsed()?.items ?? [], 'request'));
  readonly folderCount = computed(() => this.countItems(this.parsed()?.items ?? [], 'folder'));

  open(): void {
    const collection = this.globalSelectionStore.selectedCollection?.();
    if (!collection) return;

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
    this.isLoading.set(false);
    this.isOpen.set(true);
  }

  close(): void {
    if (this.isLoading()) return;
    this.isOpen.set(false);
  }

  setSource(source: 'curl' | 'file'): void {
    this.source.set(source);
    this.parsed.set(null);
    this.errorMessage.set(null);
  }

  async onFileSelected(event: Event): Promise<void> {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    this.fileName.set(file.name);
    this.parsed.set(null);
    this.errorMessage.set(null);
    try {
      this.fileText.set(await file.text());
    } catch {
      this.fileText.set('');
      this.errorMessage.set('Die ausgewählte Datei konnte nicht gelesen werden.');
    }
  }

  parseInput(): void {
    this.errorMessage.set(null);
    try {
      const parsed = this.source() === 'curl'
        ? parseCurlImport(this.curlText())
        : parseCollectionImportJson(this.fileText());
      this.parsed.set(parsed);
      this.newFolderName.set(parsed.name);
      this.destination.set(parsed.sourceFormat === 'yaata' ? 'collection' : 'new');
    } catch (error) {
      this.parsed.set(null);
      this.errorMessage.set(error instanceof Error ? error.message : 'Die Importdaten konnten nicht gelesen werden.');
    }
  }

  async importItems(): Promise<void> {
    const parsed = this.parsed();
    const collectionId = this.globalSelectionStore.selectedCollection?.()?.id;
    if (!parsed || !collectionId) return;
    if (this.destination() === 'existing' && !this.targetFolderId()) {
      this.errorMessage.set('Bitte wähle einen Zielordner aus.');
      return;
    }
    if (this.destination() === 'new' && !this.newFolderName().trim()) {
      this.errorMessage.set('Bitte gib einen Namen für den Importordner ein.');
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
      this.isOpen.set(false);
    } catch (error) {
      this.globalSelectionStore.reloadWorkspaces(collectionId);
      const completed = error instanceof CollectionImportError ? error.completed : {folders: 0, requests: 0};
      const originalError = error instanceof CollectionImportError ? error.originalError : error;
      const detail = (originalError as {error?: {detail?: string}; message?: string} | null)?.error?.detail
        ?? (originalError as {message?: string} | null)?.message;
      const partialMessage = completed.folders || completed.requests
        ? ` Bereits gespeichert: ${completed.folders} Ordner und ${completed.requests} Anfragen.`
        : '';
      this.errorMessage.set(`Der Import ist fehlgeschlagen.${partialMessage}${detail ? ` ${detail}` : ''}`);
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

  private countItems(items: TransferItem[], type: TransferItem['type']): number {
    return items.reduce((count, item) => count + (item.type === type ? 1 : 0)
      + (item.type === 'folder' ? this.countItems(item.items, type) : 0), 0);
  }
}
