import {Component, inject, signal} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {Router} from '@angular/router';
import {CollectionService} from 'services/collection.service';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {UUID} from 'types/UUID';

@Component({
  selector: 'app-collection-modal',
  imports: [FormsModule],
  templateUrl: './collection-modal.component.html',
})
export class CollectionModalComponent {
  private readonly collectionService = inject(CollectionService);
  private readonly globalSelectionStore = inject(GlobalSelectionStore);
  private readonly router = inject(Router);

  readonly isOpen = signal(false);
  readonly isLoading = signal(false);
  readonly nameInput = signal('');
  readonly errorMessage = signal<string | null>(null);
  private workspaceId: UUID | null = null;

  openCreate(workspaceId: UUID) {
    this.workspaceId = workspaceId;
    this.nameInput.set('');
    this.errorMessage.set(null);
    this.isOpen.set(true);
  }

  close() {
    if (this.isLoading()) return;
    this.isOpen.set(false);
    this.errorMessage.set(null);
  }

  save() {
    if (this.isLoading() || !this.workspaceId) return;
    const name = this.nameInput().trim();
    if (!name) {
      this.errorMessage.set('Bitte gib einen Namen für die Collection ein.');
      return;
    }

    const workspaceId = this.workspaceId;
    this.isLoading.set(true);
    this.errorMessage.set(null);
    this.collectionService.createCollection(workspaceId, name).subscribe({
      next: collection => {
        this.isLoading.set(false);
        this.globalSelectionStore.addCollection(workspaceId, collection);
        this.close();
        if (this.globalSelectionStore.selectedWorkspace?.()?.workspace.id === workspaceId) {
          this.router.navigate(['workspace', workspaceId, 'collection', collection.id]);
        }
      },
      error: err => {
        this.isLoading.set(false);
        this.errorMessage.set(err?.error?.detail || 'Fehler beim Erstellen der Collection.');
      }
    });
  }
}