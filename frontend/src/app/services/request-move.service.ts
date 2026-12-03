import {inject, Injectable, signal} from '@angular/core';
import {firstValueFrom} from 'rxjs';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {RequestService} from 'services/request.service';
import {UUID} from 'types/UUID';

@Injectable({providedIn: 'root'})
export class RequestMoveService {
  private readonly requestService = inject(RequestService);
  private readonly globalSelectionStore = inject(GlobalSelectionStore);

  readonly errorMessage = signal<string | null>(null);
  readonly isMoving = signal<boolean>(false);

  async moveRequest(requestId: UUID, sourceFolderId: UUID, targetFolderId: UUID, collectionId: UUID): Promise<void> {
    if (sourceFolderId === targetFolderId || this.isMoving()) return;

    this.errorMessage.set(null);
    this.isMoving.set(true);
    try {
      await firstValueFrom(this.requestService.updateRequest(requestId, {folder_id: targetFolderId}));
      this.globalSelectionStore.reloadWorkspaces(collectionId);
    } catch (error) {
      const detail = (error as {error?: {detail?: string}} | null)?.error?.detail;
      this.errorMessage.set(detail || 'Die Anfrage konnte nicht in den Zielordner verschoben werden.');
    } finally {
      this.isMoving.set(false);
    }
  }

  clearError(): void {
    this.errorMessage.set(null);
  }
}
