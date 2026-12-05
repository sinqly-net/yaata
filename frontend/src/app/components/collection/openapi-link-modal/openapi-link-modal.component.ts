import {Component, inject, OnDestroy, output, signal} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {firstValueFrom} from 'rxjs';
import {FolderService, OpenApiSyncReport} from 'services/folder.service';
import {Folder} from 'types/Folder';
import {I18nPipe} from 'pipes/i18n.pipe';
import {ImportError, ImportParams} from 'utils/import-diagnostics';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {CollaborationResourceType, WorkspaceCollaborationService} from 'services/workspace-collaboration.service';

@Component({
  selector: 'app-openapi-link-modal',
  imports: [FormsModule, I18nPipe],
  templateUrl: './openapi-link-modal.component.html',
})
export class OpenApiLinkModalComponent implements OnDestroy {
  readonly isOpen = signal(false);
  readonly folder = signal<Folder | null>(null);
  readonly url = signal('');
  readonly isLoading = signal(false);
  readonly errorMessage = signal<string | null>(null);
  readonly errorKey = signal<string | null>(null);
  readonly errorParams = signal<ImportParams>({});
  readonly statusKey = signal<string | null>(null);
  readonly syncReport = signal<OpenApiSyncReport | null>(null);
  readonly changed = output<void>();
  protected readonly collaboration = inject(WorkspaceCollaborationService);
  private readonly selectionStore = inject(GlobalSelectionStore);
  private lockedResources: Array<{type: CollaborationResourceType; id: string}> = [];

  constructor(private readonly folderService: FolderService) {}

  ngOnDestroy(): void {
    this.releaseLocks();
  }

  openForFolder(folder: Folder): void {
    this.releaseLocks();
    const collectionId = this.selectionStore.selectedCollection?.()?.id;
    this.lockedResources = [
      {type: 'folder', id: folder.id},
      ...(collectionId ? [{type: 'collection' as const, id: collectionId}] : []),
    ];
    for (const resource of this.lockedResources) this.collaboration.acquireLock(resource.type, resource.id);
    this.folder.set(folder);
    this.url.set(folder.openapi_url ?? '');
    this.errorMessage.set(null);
    this.errorKey.set(null);
    this.errorParams.set({});
    this.statusKey.set(null);
    this.syncReport.set(null);
    this.isLoading.set(false);
    this.isOpen.set(true);
  }

  close(): void {
    if (this.isLoading()) return;
    this.releaseLocks();
    this.isOpen.set(false);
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

  hasLinkedUrl(): boolean {
    return !!this.folder()?.openapi_url;
  }

  urlIsUnchanged(): boolean {
    return !!this.folder()?.openapi_url && this.url().trim() === this.folder()?.openapi_url;
  }

  isValidUrl(): boolean {
    try {
      const parsed = new URL(this.url().trim());
      return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password;
    } catch {
      return false;
    }
  }

  async saveLink(): Promise<void> {
    if (this.isReadOnly()) return;
    const folder = this.folder();
    const url = this.url().trim();
    if (!folder || !this.isValidUrl()) {
      this.errorMessage.set(null);
      this.errorKey.set('collection.openapi.invalidUrl');
      this.statusKey.set(null);
      return;
    }

    this.startAction();
    try {
      const updated = await firstValueFrom(this.folderService.linkOpenApi(folder.id, url));
      this.folder.set(updated);
      this.url.set(updated.openapi_url ?? url);
      this.statusKey.set('collection.openapi.linked');
      this.changed.emit();
    } catch (error) {
      this.setError(error, 'collection.openapi.saveError');
    } finally {
      this.isLoading.set(false);
    }
  }

  async synchronize(): Promise<void> {
    if (this.isReadOnly()) return;
    const folder = this.folder();
    const url = folder?.openapi_url;
    if (!folder || !url) return;

    this.startAction();
    try {
      const report = await this.folderService.syncOpenApi(folder.id, url);
      this.syncReport.set(report);
      this.statusKey.set('collection.openapi.report');
      this.changed.emit();
    } catch (error) {
      this.setError(error, 'collection.openapi.syncError');
    } finally {
      this.isLoading.set(false);
    }
  }

  async unlink(): Promise<void> {
    if (this.isReadOnly()) return;
    const folder = this.folder();
    if (!folder) return;

    this.startAction();
    try {
      const updated = await firstValueFrom(this.folderService.unlinkOpenApi(folder.id));
      this.folder.set(updated);
      this.url.set('');
      this.statusKey.set('collection.openapi.unlinked');
      this.changed.emit();
    } catch (error) {
      this.setError(error, 'collection.openapi.unlinkError');
    } finally {
      this.isLoading.set(false);
    }
  }

  private startAction(): void {
    this.errorMessage.set(null);
    this.errorKey.set(null);
    this.errorParams.set({});
    this.statusKey.set(null);
    this.syncReport.set(null);
    this.isLoading.set(true);
  }

  private setError(error: unknown, fallback: string): void {
    if (error instanceof ImportError) {
      this.errorKey.set(error.key);
      this.errorParams.set(error.params);
      return;
    }
    if ((error as {status?: number} | null)?.status === 423) {
      this.errorKey.set('collection.collaboration.writeConflict');
      return;
    }
    const value = error as {error?: {detail?: string}; message?: string};
    const detail = (typeof value?.error?.detail === 'string' ? value.error.detail : null) || value?.message;
    if (detail) this.errorMessage.set(detail);
    else this.errorKey.set(fallback);
  }
}