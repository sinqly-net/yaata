import {inject, Injectable, signal} from '@angular/core';
import {firstValueFrom} from 'rxjs';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {CollectionItemType, CollectionService} from 'services/collection.service';
import {UUID} from 'types/UUID';
import {injectServiceTranslations} from 'services/service-translations';
import {WorkspaceCollaborationService, CollaborationResourceType} from 'services/workspace-collaboration.service';
import {Folder} from 'types/Folder';

@Injectable({providedIn: 'root'})
export class RequestMoveService {
  private readonly collectionService = inject(CollectionService);
  private readonly globalSelectionStore = inject(GlobalSelectionStore);
  private readonly translate = injectServiceTranslations();
  private readonly collaboration = inject(WorkspaceCollaborationService);

  readonly errorMessage = signal<string | null>(null);
  readonly isMoving = signal<boolean>(false);

  async moveTreeItem(
    itemType: CollectionItemType,
    itemId: UUID,
    targetParentId: UUID | null,
    targetIndex: number,
    collectionId: UUID,
    sourceParentIdOverride?: UUID | null,
  ): Promise<void> {
    if (this.isMoving()) return;

    const collection = this.globalSelectionStore.selectedCollection?.();
    const sourceParentId = sourceParentIdOverride ?? this.findParentFolder(collection?.folders ?? [], itemType, itemId);
    const resources: Array<{type: CollaborationResourceType; id: UUID}> = [
      {type: 'collection', id: collectionId},
      {type: itemType, id: itemId},
      ...(sourceParentId ? [{type: 'folder' as const, id: sourceParentId}] : []),
      ...(targetParentId ? [{type: 'folder' as const, id: targetParentId}] : []),
    ];
    const uniqueResources = [...new Map(resources.map(resource => [`${resource.type}:${resource.id}`, resource])).values()];
    const unavailableResource = uniqueResources.find(resource => !this.collaboration.canEdit(resource.type, resource.id));
    if (unavailableResource) {
      const owner = this.collaboration.lockOwner(unavailableResource.type, unavailableResource.id);
      this.errorMessage.set(owner && !owner.mine
        ? this.translate.instant('service.errors.resourceLocked', {userName: owner.userName})
        : this.translate.instant('service.errors.collaborationUnavailable'));
      return;
    }

    this.errorMessage.set(null);
    this.isMoving.set(true);
    for (const resource of uniqueResources) this.collaboration.acquireLock(resource.type, resource.id);
    try {
      await firstValueFrom(this.collectionService.reorderItem(collectionId, {
        item_type: itemType,
        item_id: itemId,
        target_parent_id: targetParentId,
        target_index: targetIndex,
      }));
      this.globalSelectionStore.reloadWorkspaces(collectionId);
    } catch (error) {
      const detail = (error as {error?: {detail?: string | {code?: string; owner?: string}}} | null)?.error?.detail;
      if (typeof detail === 'string') {
        this.errorMessage.set(detail);
      } else if (detail?.code === 'resource_locked') {
        this.errorMessage.set(this.translate.instant('service.errors.resourceLocked', {userName: detail.owner ?? ''}));
      } else {
        this.errorMessage.set(this.translate.instant('service.errors.itemMoveFailed'));
      }
    } finally {
      for (const resource of uniqueResources) this.collaboration.releaseLock(resource.type, resource.id);
      this.isMoving.set(false);
    }
  }

  async moveRequest(
    requestId: UUID,
    sourceFolderId: UUID,
    targetFolderId: UUID,
    collectionId: UUID,
    targetIndex?: number,
  ): Promise<void> {
    if (sourceFolderId === targetFolderId && targetIndex === undefined) return;
    return this.moveTreeItem('request', requestId, targetFolderId, targetIndex ?? Number.MAX_SAFE_INTEGER, collectionId, sourceFolderId);
  }

  private findParentFolder(folders: Folder[], itemType: CollectionItemType, itemId: UUID, parentId: UUID | null = null): UUID | null {
    for (const folder of folders) {
      if (itemType === 'folder' && folder.id === itemId) return parentId;
      if (itemType === 'request' && folder.requests?.some(request => request.id === itemId)) return folder.id;
      const nestedParent = this.findParentFolder(folder.folders ?? [], itemType, itemId, folder.id);
      if (nestedParent !== null || (itemType === 'folder' && folder.folders?.some(child => child.id === itemId))) return nestedParent;
    }
    return null;
  }

  clearError(): void {
    this.errorMessage.set(null);
  }
}
