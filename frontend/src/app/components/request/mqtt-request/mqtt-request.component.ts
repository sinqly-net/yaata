import {Component, effect, inject, OnDestroy, signal, untracked} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {firstValueFrom, Subscription} from 'rxjs';
import {CurrentRequestStore} from 'stores/current-request.store';
import {EnvironmentSelectionService} from 'services/environment-selection.service';
import {MqttPublishResult, MqttRequestService, MqttSubscribeFrame} from 'services/mqtt-request.service';
import {RequestService} from 'services/request.service';
import {MqttRequestConfig} from 'types/Request';
import {UUID} from 'types/UUID';
import {VariableInputComponent} from 'components/variable-input/variable-input.component';
import {I18nPipe} from 'pipes/i18n.pipe';

class LocalMqttError extends Error {}

type MqttMessage = Extract<MqttSubscribeFrame, {type: 'message'}>;
type MqttStatus = 'idle' | 'saving' | 'publishing' | 'starting' | 'running' | 'ended' | 'stopped' | 'error';

const EMPTY_CONFIG: MqttRequestConfig = {
  host: '', port: 1883, topic: '', action: 'publish', payload: '', qos: 0, tls: false, username: null, password: null,
};
const MAX_MESSAGES = 200;
const MAX_MESSAGE_TEXT = 2 * 1024 * 1024;

@Component({
  selector: 'app-mqtt-request',
  imports: [FormsModule, VariableInputComponent, I18nPipe],
  templateUrl: './mqtt-request.component.html',
})
export class MqttRequestComponent implements OnDestroy {
  readonly requestStore = inject(CurrentRequestStore);
  private readonly requestService = inject(RequestService);
  private readonly mqttService = inject(MqttRequestService);
  private readonly environmentSelection = inject(EnvironmentSelectionService);

  configuration = signal<MqttRequestConfig>({...EMPTY_CONFIG});
  messages = signal<MqttMessage[]>([]);
  messagesTruncated = signal(false);
  status = signal<MqttStatus>('idle');
  errorMessage = signal<string | null>(null);
  errorIsTranslationKey = signal(false);
  publishResult = signal<MqttPublishResult | null>(null);
  isSaving = signal(false);

  private requestId: UUID | null = null;
  private subscribeSubscription: Subscription | null = null;
  private subscribeGeneration = 0;
  private destroyed = false;
  private readonly requestChangeEffect = effect(() => {
    const requestId = this.requestStore.id();
    const requestType = this.requestStore.request_type();
    if (requestType !== 'mqtt' || requestId === this.requestId) return;

    this.cancelSubscription(false);
    this.requestId = requestId;
    const savedConfig = untracked(() => this.requestStore.mqtt_config?.() ?? null);
    this.configuration.set({...EMPTY_CONFIG, ...(savedConfig ?? {})});
    this.messages.set([]);
    this.messagesTruncated.set(false);
    this.status.set('idle');
    this.errorMessage.set(null);
    this.publishResult.set(null);
  });

  setHost(host: string) {
    this.configuration.update(config => ({...config, host}));
  }

  setPort(port: number | string) {
    const parsedPort = Number(port);
    if (Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535) {
      this.configuration.update(config => ({...config, port: parsedPort}));
    }
  }

  setTopic(topic: string) {
    this.configuration.update(config => ({...config, topic}));
  }

  setPayload(payload: string) {
    this.configuration.update(config => ({...config, payload}));
  }

  setAction(action: string) {
    if (action === 'publish' || action === 'subscribe') {
      this.configuration.update(config => ({...config, action}));
      this.errorMessage.set(null);
      this.publishResult.set(null);
    }
  }

  setQos(qos: number | string) {
    const parsedQos = Number(qos);
    if (parsedQos === 0 || parsedQos === 1 || parsedQos === 2) {
      this.configuration.update(config => ({...config, qos: parsedQos}));
    }
  }

  setTls(tls: boolean) {
    this.configuration.update(config => ({...config, tls}));
  }

  setUsername(username: string) {
    this.configuration.update(config => ({...config, username: username || null}));
  }

  setPassword(password: string) {
    this.configuration.update(config => ({...config, password: password || null}));
  }

  async saveConfiguration() {
    this.errorMessage.set(null);
    this.status.set('saving');
    try {
      await this.persistConfiguration();
      this.status.set('idle');
    } catch (error) {
      this.showError(error, 'request.mqtt.errors.save');
    }
  }

  async publishMessage() {
    this.errorMessage.set(null);
    this.publishResult.set(null);
    this.status.set('publishing');
    try {
      const requestId = await this.persistConfiguration();
      const result = await firstValueFrom(this.mqttService.publish(requestId, this.environmentSelection.selectedEnvironmentId()));
      this.publishResult.set(result);
      this.status.set('ended');
    } catch (error) {
      this.showError(error, 'request.mqtt.errors.publish');
    }
  }

  async startSubscription() {
    this.cancelSubscription(false);
    const generation = ++this.subscribeGeneration;
    this.errorMessage.set(null);
    this.publishResult.set(null);
    this.messages.set([]);
    this.messagesTruncated.set(false);
    this.status.set('starting');
    try {
      const requestId = await this.persistConfiguration();
      if (this.destroyed || generation !== this.subscribeGeneration || requestId !== this.requestStore.id()) return;
      this.subscribeSubscription = this.mqttService.subscribe(requestId, this.environmentSelection.selectedEnvironmentId()).subscribe({
        next: frame => this.handleSubscribeFrame(frame),
        error: error => {
          this.showError(error, 'request.mqtt.errors.stream');
          this.subscribeSubscription = null;
        },
        complete: () => {
          if (this.status() === 'running' || this.status() === 'starting') this.status.set('ended');
          this.subscribeSubscription = null;
        },
      });
    } catch (error) {
      this.showError(error, 'request.mqtt.errors.start');
    }
  }

  stopSubscription() {
    this.cancelSubscription(true);
  }

  ngOnDestroy() {
    this.destroyed = true;
    this.cancelSubscription(false);
  }

  private async persistConfiguration(): Promise<UUID> {
    const requestId = this.requestStore.id();
    if (!requestId) throw new LocalMqttError('request.mqtt.errors.request');
    const configuration = this.configuration();
    if (!configuration.host.trim()) throw new LocalMqttError('request.mqtt.errors.host');
    if (!configuration.topic.trim()) throw new LocalMqttError('request.mqtt.errors.topic');
    if (!!configuration.username !== !!configuration.password) throw new LocalMqttError('request.mqtt.errors.credentials');
    if (configuration.username && !/^\$\{env\.[A-Za-z_][A-Za-z0-9_]*}$/.test(configuration.username)) {
      throw new LocalMqttError('request.mqtt.errors.username');
    }
    if (configuration.password && !/^\$\{env\.[A-Za-z_][A-Za-z0-9_]*}$/.test(configuration.password)) {
      throw new LocalMqttError('request.mqtt.errors.password');
    }
    if (configuration.username && !configuration.tls) throw new LocalMqttError('request.mqtt.errors.tls');

    this.isSaving.set(true);
    try {
      const updatedRequest = await firstValueFrom(this.requestService.updateRequest(requestId, {mqtt_config: configuration}));
      if (this.requestStore.id() === requestId) this.requestStore.update(updatedRequest);
      return requestId;
    } finally {
      this.isSaving.set(false);
    }
  }

  private handleSubscribeFrame(frame: MqttSubscribeFrame) {
    if (frame.type === 'start') {
      this.status.set('running');
      return;
    }
    if (frame.type === 'error') {
      this.errorIsTranslationKey.set(false);
      this.errorMessage.set(frame.message);
      this.status.set('error');
      return;
    }
    if (frame.type === 'end') {
      if (this.status() === 'running' || this.status() === 'starting') this.status.set('ended');
      return;
    }
    const nextMessages = [...this.messages(), frame];
    let totalText = nextMessages.reduce((total, message) => total + message.payload.length, 0);
    while (nextMessages.length > MAX_MESSAGES || totalText > MAX_MESSAGE_TEXT) {
      totalText -= nextMessages.shift()!.payload.length;
      this.messagesTruncated.set(true);
    }
    this.messages.set(nextMessages);
  }

  private cancelSubscription(markStopped: boolean) {
    this.subscribeGeneration++;
    this.subscribeSubscription?.unsubscribe();
    this.subscribeSubscription = null;
    if (markStopped && (this.status() === 'running' || this.status() === 'starting')) this.status.set('stopped');
  }


  private showError(error: unknown, fallback: string) {
    const message = (error as {error?: {detail?: string}; message?: string})?.error?.detail
      || (error as {message?: string})?.message;
    this.errorIsTranslationKey.set(error instanceof LocalMqttError || !message);
    this.errorMessage.set(message || fallback);
    this.status.set('error');
  }
}