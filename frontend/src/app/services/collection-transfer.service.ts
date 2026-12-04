import {inject, Injectable} from '@angular/core';
import {firstValueFrom} from 'rxjs';
import {CreateFolderPayload, FolderService} from 'services/folder.service';
import {CreateRequestPayload, RequestService} from 'services/request.service';
import {UUID} from 'types/UUID';
import {ParsedCollection, TransferItem} from 'utils/collection-transfer';
import {injectServiceTranslations} from 'services/service-translations';

export interface CollectionImportResult {
  folders: number;
  requests: number;
}

export class CollectionImportError extends Error {
  constructor(
    message: string,
    readonly completed: CollectionImportResult,
    readonly originalError: unknown,
  ) {
    super(message);
    this.name = 'CollectionImportError';
  }
}

@Injectable({providedIn: 'root'})
export class CollectionTransferService {
  private readonly folderService = inject(FolderService);
  private readonly requestService = inject(RequestService);
  private readonly translate = injectServiceTranslations();

  async importIntoCollection(
    parsed: ParsedCollection,
    collectionId: UUID,
    targetFolderId?: UUID,
    newFolderName?: string,
    importToCollectionRoot = false,
  ): Promise<CollectionImportResult> {
    const completed: CollectionImportResult = {folders: 0, requests: 0};
    try {
      let destinationFolderId = targetFolderId;
      if (!destinationFolderId && !importToCollectionRoot) {
        const rootFolder: CreateFolderPayload = {
          name: newFolderName?.trim() || parsed.name,
          collection_id: collectionId,
        };
        const created = await firstValueFrom(this.folderService.createFolder(rootFolder));
        destinationFolderId = created.id;
        completed.folders++;
      }

      await this.createItems(parsed.items, destinationFolderId, collectionId, completed);
      return completed;
    } catch (error) {
      throw new CollectionImportError(this.translate.instant('service.errors.importAborted'), completed, error);
    }
  }

  private async createItems(
    items: TransferItem[],
    parentFolderId: UUID | undefined,
    collectionId: UUID,
    completed: CollectionImportResult,
  ): Promise<void> {
    for (const item of items) {
      if (item.type === 'folder') {
        const payload: CreateFolderPayload = {
          name: item.name,
          ...(parentFolderId ? {parent_id: parentFolderId} : {collection_id: collectionId}),
        };
        const folder = await firstValueFrom(this.folderService.createFolder(payload));
        completed.folders++;
        await this.createItems(item.items, folder.id, collectionId, completed);
        continue;
      }

      if (!parentFolderId) throw new Error(this.translate.instant('service.errors.requestNeedsFolder'));

      const payload: CreateRequestPayload = {
        name: item.request.name,
        folder_id: parentFolderId,
        method: item.request.method,
        request_type: item.request.request_type ?? 'http',
        ...(item.request.kafka_config ? {kafka_config: item.request.kafka_config} : {}),
        ...(item.request.mqtt_config ? {mqtt_config: item.request.mqtt_config} : {}),
        url: item.request.url,
        headers: item.request.headers,
        query_params: item.request.query_params,
        body: item.request.body,
      };
      await firstValueFrom(this.requestService.createRequest(payload));
      completed.requests++;
    }
  }
}
