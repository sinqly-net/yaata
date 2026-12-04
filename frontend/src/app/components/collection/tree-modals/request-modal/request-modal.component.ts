import {Component, inject, output, signal} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {RequestService} from 'services/request.service';
import {UUID} from 'types/UUID';
import {KafkaRequestConfig, MqttRequestConfig, Request, RequestMethode, RequestType} from 'types/Request';
import {MethodSelectComponent} from 'components/method-select/method-select.component';
import {I18nPipe} from 'pipes/i18n.pipe';

@Component({
  selector: 'app-request-modal',
  imports: [FormsModule, MethodSelectComponent, I18nPipe],
  templateUrl: './request-modal.component.html',
  styleUrl: './request-modal.component.scss',
})
export class RequestModalComponent {
  private readonly requestService = inject(RequestService);

  isOpen = signal<boolean>(false);
  mode = signal<'create' | 'rename'>('create');
  requestId = signal<UUID | null>(null);

  name = signal<string>('');
  method = signal<RequestMethode>('GET');
  requestType = signal<RequestType>('http');
  url = signal<string>('');
  kafkaConfig = signal<KafkaRequestConfig>({
    broker: '', topic: '', action: 'publish', consumer_group: '', offset: 'latest', payload: '',
    security_protocol: 'PLAINTEXT', sasl_mechanism: null, sasl_plain_username: null, sasl_plain_password: null,
  });
  mqttConfig = signal<MqttRequestConfig>({
    host: '', port: 1883, topic: '', action: 'publish', payload: '', qos: 0, tls: false, username: null, password: null,
  });
  folderId = signal<UUID | null>(null);
  availableFolders = signal<Array<{ id: UUID; name: string }>>([]);

  isLoading = signal<boolean>(false);
  errorMessage = signal<string | null>(null);
  errorKey = signal<string | null>(null);

  saved = output<Request>();

  openCreate(folderId: UUID, folders: Array<{ id: UUID; name: string }>) {
    this.mode.set('create');
    this.requestId.set(null);
    this.name.set('');
    this.method.set('GET');
    this.requestType.set('http');
    this.url.set('');
    this.kafkaConfig.set({
      broker: '', topic: '', action: 'publish', consumer_group: '', offset: 'latest', payload: '',
      security_protocol: 'PLAINTEXT', sasl_mechanism: null, sasl_plain_username: null, sasl_plain_password: null,
    });
    this.mqttConfig.set({
      host: '', port: 1883, topic: '', action: 'publish', payload: '', qos: 0, tls: false, username: null, password: null,
    });
    this.folderId.set(folderId);
    this.availableFolders.set(folders);
    this.errorMessage.set(null);
    this.errorKey.set(null);
    this.isLoading.set(false);
    this.isOpen.set(true);
  }

  openRename(request: Request) {
    this.mode.set('rename');
    this.requestId.set(request.id);
    this.name.set(request.name);
    this.method.set(request.method || 'GET');
    this.requestType.set(request.request_type ?? 'http');
    this.url.set(request.url || '');
    this.folderId.set(null);
    this.availableFolders.set([]);
    this.errorMessage.set(null);
    this.errorKey.set(null);
    this.isLoading.set(false);
    this.isOpen.set(true);
  }

  close() {
    this.isOpen.set(false);
    this.errorMessage.set(null);
    this.errorKey.set(null);
    this.isLoading.set(false);
  }

  onSubmit() {
    const trimmedName = this.name().trim();
    this.errorMessage.set(null);
    this.errorKey.set(null);
    if (!trimmedName) {
      this.errorKey.set('collection.request.nameRequired');
      return;
    }

    this.isLoading.set(true);
    this.errorMessage.set(null);

    if (this.mode() === 'create') {
      const targetFolder = this.folderId();
      if (!targetFolder) {
        this.errorKey.set('collection.common.selectTargetFolder');
        this.isLoading.set(false);
        return;
      }

      this.requestService.createRequest({
        name: trimmedName,
        folder_id: targetFolder,
        method: this.method(),
        request_type: this.requestType(),
        url: this.url().trim(),
        ...(this.requestType() === 'kafka' ? {kafka_config: this.kafkaConfig()} : {}),
        ...(this.requestType() === 'mqtt' ? {mqtt_config: this.mqttConfig()} : {}),
      }).subscribe({
        next: (created) => {
          this.isLoading.set(false);
          this.saved.emit(created);
          this.close();
        },
        error: (err) => {
          this.isLoading.set(false);
          if (err?.error?.detail) this.errorMessage.set(err.error.detail);
          else this.errorKey.set('collection.request.createError');
        }
      });
    } else {
      const reqId = this.requestId();
      if (!reqId) return;

      this.requestService.updateRequest(reqId, {
        name: trimmedName,
      }).subscribe({
        next: (updated) => {
          this.isLoading.set(false);
          this.saved.emit(updated);
          this.close();
        },
        error: (err) => {
          this.isLoading.set(false);
          if (err?.error?.detail) this.errorMessage.set(err.error.detail);
          else this.errorKey.set('collection.request.renameError');
        }
      });
    }
  }
}
