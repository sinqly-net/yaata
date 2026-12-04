import {inject, Injectable, signal} from '@angular/core';
import {firstValueFrom} from 'rxjs';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {CollectionItemType, CollectionService} from 'services/collection.service';
import {UUID} from 'types/UUID';
import {injectServiceTranslations} from 'services/service-translations';

@Injectable({providedIn: 'root'})
export class RequestMoveService {
  private readonly collectionService = inject(CollectionService);
  private readonly globalSelectionStore = inject(GlobalSelectionStore);
  private readonly translate = injectServiceTranslations();

  readonly errorMessage = signal<string | null>(null);
  readonly isMoving = signal<boolean>(false);

  async moveTreeItem(
    itemType: CollectionItemType,
    itemId: UUID,
    targetParentId: UUID | null,
    targetIndex: number,
    collectionId: UUID,
  ): Promise<void> {
    if (this.isMoving()) return;

    this.errorMessage.set(null);
    this.isMoving.set(true);
    try {
      await firstValueFrom(this.collectionService.reorderItem(collectionId, {
        item_type: itemType,
        item_id: itemId,
        target_parent_id: targetParentId,
        target_index: targetIndex,
      }));
      this.globalSelectionStore.reloadWorkspaces(collectionId);
    } catch (error) {
      const detail = (error as {error?: {detail?: string}} | null)?.error?.detail;
      this.errorMessage.set(detail || this.translate.instant('service.errors.itemMoveFailed'));
    } finally {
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
    return this.moveTreeItem('request', requestId, targetFolderId, targetIndex ?? Number.MAX_SAFE_INTEGER, collectionId);
  }

  clearError(): void {
    this.errorMessage.set(null);
  }
}
