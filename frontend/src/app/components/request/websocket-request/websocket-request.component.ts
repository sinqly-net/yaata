import {Component, effect, inject, OnDestroy, signal} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {firstValueFrom} from 'rxjs';
import {CurrentRequestStore} from 'stores/current-request.store';
import {EnvironmentSelectionService} from 'services/environment-selection.service';
import {RequestService} from 'services/request.service';
import {WebSocketRequestClientService} from 'services/websocket-request-client.service';
import {VariableInputComponent} from 'components/variable-input/variable-input.component';
import {RequestConfigHeaders} from 'components/request/request-config/headers/request-config-headers.component';
import {UUID} from 'types/UUID';
import {I18nPipe} from 'pipes/i18n.pipe';

@Component({
  selector: 'app-websocket-request',
  imports: [FormsModule, VariableInputComponent, RequestConfigHeaders, I18nPipe],
  providers: [WebSocketRequestClientService],
  templateUrl: './websocket-request.component.html',
})
export class WebSocketRequestComponent implements OnDestroy {
  protected readonly requestStore = inject(CurrentRequestStore);
  protected readonly environmentSelection = inject(EnvironmentSelectionService);
  protected readonly client = inject(WebSocketRequestClientService);
  private readonly requestService = inject(RequestService);

  readonly messageDraft = signal('');
  readonly isSaving = signal(false);
  readonly errorMessage = signal<string | null>(null);
  private observedRequestId: UUID | null = null;

  private readonly requestChangeEffect = effect(() => {
    const requestId = this.requestStore.id() || null;
    if (requestId === this.observedRequestId) return;
    this.observedRequestId = requestId;
    this.client.disconnect();
    this.client.messages.set([]);
    this.client.errorMessage.set(null);
    this.messageDraft.set('');
    this.errorMessage.set(null);
  });

  get isConnected(): boolean {
    return this.client.status() === 'connected';
  }

  async connect(): Promise<void> {
    const requestId = this.requestStore.id() as UUID;
    if (!requestId || this.client.status() === 'connecting' || this.isConnected) return;
    if (!this.requestStore.url().trim()) {
      this.errorMessage.set('request.websocket.errors.url');
      return;
    }

    this.isSaving.set(true);
    this.errorMessage.set(null);
    try {
      const updatedRequest = await firstValueFrom(this.requestService.updateRequest(requestId, {
        url: this.requestStore.url().trim(),
        headers: this.requestStore.headers(),
      }));
      if (this.requestStore.id() !== requestId) return;
      this.requestStore.update(updatedRequest);
      this.client.connect(requestId, this.environmentSelection.selectedEnvironmentId());
    } catch {
      this.errorMessage.set('request.websocket.errors.save');
    } finally {
      this.isSaving.set(false);
    }
  }

  disconnect(): void {
    this.client.disconnect();
  }

  sendMessage(): void {
    const message = this.messageDraft();
    if (!message || !this.client.send(message)) return;
    this.messageDraft.set('');
  }

  ngOnDestroy(): void {
    this.client.disconnect();
  }
}