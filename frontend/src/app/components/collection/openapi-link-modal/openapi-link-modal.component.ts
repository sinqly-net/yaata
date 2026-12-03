import {Component, output, signal} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {firstValueFrom} from 'rxjs';
import {FolderService, OpenApiSyncReport} from 'services/folder.service';
import {Folder} from 'types/Folder';

@Component({
  selector: 'app-openapi-link-modal',
  imports: [FormsModule],
  templateUrl: './openapi-link-modal.component.html',
})
export class OpenApiLinkModalComponent {
  readonly isOpen = signal(false);
  readonly folder = signal<Folder | null>(null);
  readonly url = signal('');
  readonly isLoading = signal(false);
  readonly errorMessage = signal<string | null>(null);
  readonly statusMessage = signal<string | null>(null);
  readonly changed = output<void>();

  constructor(private readonly folderService: FolderService) {}

  openForFolder(folder: Folder): void {
    this.folder.set(folder);
    this.url.set(folder.openapi_url ?? '');
    this.errorMessage.set(null);
    this.statusMessage.set(null);
    this.isLoading.set(false);
    this.isOpen.set(true);
  }

  close(): void {
    if (this.isLoading()) return;
    this.isOpen.set(false);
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
    const folder = this.folder();
    const url = this.url().trim();
    if (!folder || !this.isValidUrl()) {
      this.errorMessage.set('Bitte gib eine gültige HTTP- oder HTTPS-URL ohne Zugangsdaten ein.');
      return;
    }

    this.startAction();
    try {
      const updated = await firstValueFrom(this.folderService.linkOpenApi(folder.id, url));
      this.folder.set(updated);
      this.url.set(updated.openapi_url ?? url);
      this.statusMessage.set('OpenAPI-URL verknüpft. Die vorhandenen Anfragen bleiben erhalten.');
      this.changed.emit();
    } catch (error) {
      this.setError(error, 'Die OpenAPI-URL konnte nicht gespeichert werden.');
    } finally {
      this.isLoading.set(false);
    }
  }

  async synchronize(): Promise<void> {
    const folder = this.folder();
    const url = folder?.openapi_url;
    if (!folder || !url) return;

    this.startAction();
    try {
      const report = await this.folderService.syncOpenApi(folder.id, url);
      this.statusMessage.set(this.formatReport(report));
      this.changed.emit();
    } catch (error) {
      this.setError(error, 'Die OpenAPI-Spezifikation konnte nicht synchronisiert werden.');
    } finally {
      this.isLoading.set(false);
    }
  }

  async unlink(): Promise<void> {
    const folder = this.folder();
    if (!folder) return;

    this.startAction();
    try {
      const updated = await firstValueFrom(this.folderService.unlinkOpenApi(folder.id));
      this.folder.set(updated);
      this.url.set('');
      this.statusMessage.set('Verknüpfung gelöst. Ordner und Anfragen wurden nicht gelöscht.');
      this.changed.emit();
    } catch (error) {
      this.setError(error, 'Die OpenAPI-Verknüpfung konnte nicht gelöst werden.');
    } finally {
      this.isLoading.set(false);
    }
  }

  private startAction(): void {
    this.errorMessage.set(null);
    this.statusMessage.set(null);
    this.isLoading.set(true);
  }

  private formatReport(report: OpenApiSyncReport): string {
    return `Synchronisierung abgeschlossen: ${report.created} neu, ${report.updated} aktualisiert, ${report.unchanged} unverändert.`;
  }

  private setError(error: unknown, fallback: string): void {
    const value = error as {error?: {detail?: string}; message?: string};
    this.errorMessage.set(value?.error?.detail || value?.message || fallback);
  }
}