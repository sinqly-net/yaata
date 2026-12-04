import {Component, effect, inject, OnDestroy, signal, untracked} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {firstValueFrom, Subscription} from 'rxjs';
import {CurrentRequestStore} from 'stores/current-request.store';
import {EnvironmentSelectionService} from 'services/environment-selection.service';
import {KafkaConsumeFrame, KafkaRequestService, KafkaPublishResult} from 'services/kafka-request.service';
import {RequestService} from 'services/request.service';
import {KafkaRequestConfig, KafkaSecurityProtocol, KafkaSaslMechanism} from 'types/Request';
import {UUID} from 'types/UUID';
import {VariableInputComponent} from 'components/variable-input/variable-input.component';
import {I18nPipe} from 'pipes/i18n.pipe';

class LocalKafkaError extends Error {}

type KafkaMessage = Extract<KafkaConsumeFrame, {type: 'message'}>;
type KafkaStatus = 'idle' | 'saving' | 'publishing' | 'starting' | 'running' | 'ended' | 'stopped' | 'error';

const EMPTY_CONFIG: KafkaRequestConfig = {
  broker: '',
  topic: '',
  action: 'publish',
  consumer_group: '',
  offset: 'latest',
  payload: '',
  security_protocol: 'PLAINTEXT',
  sasl_mechanism: null,
  sasl_plain_username: null,
  sasl_plain_password: null,
};
const MAX_MESSAGES = 200;
const MAX_MESSAGE_TEXT = 2 * 1024 * 1024;

@Component({
  selector: 'app-kafka-request',
  imports: [FormsModule, VariableInputComponent, I18nPipe],
  templateUrl: './kafka-request.component.html',
})
export class KafkaRequestComponent implements OnDestroy {
  readonly requestStore = inject(CurrentRequestStore);
  private readonly requestService = inject(RequestService);
  private readonly kafkaService = inject(KafkaRequestService);
  private readonly environmentSelection = inject(EnvironmentSelectionService);

  configuration = signal<KafkaRequestConfig>({...EMPTY_CONFIG});
  payloadText = signal('');
  messages = signal<KafkaMessage[]>([]);
  messagesTruncated = signal(false);
  status = signal<KafkaStatus>('idle');
  errorMessage = signal<string | null>(null);
  errorIsTranslationKey = signal(false);
  publishResult = signal<KafkaPublishResult | null>(null);
  isSaving = signal(false);

  private requestId: UUID | null = null;
  private consumeSubscription: Subscription | null = null;
  private consumeGeneration = 0;
  private destroyed = false;
  private readonly requestChangeEffect = effect(() => {
    const requestId = this.requestStore.id();
    const requestType = this.requestStore.request_type();
    if (requestType !== 'kafka' || requestId === this.requestId) return;

    this.stopConsume(false);
    this.requestId = requestId;
    const savedConfig = untracked(() => this.requestStore.kafka_config?.() ?? null);
    const nextConfig = {...EMPTY_CONFIG, ...(savedConfig ?? {})};
    this.configuration.set(nextConfig);
    this.payloadText.set(typeof nextConfig.payload === 'string'
      ? nextConfig.payload
      : JSON.stringify(nextConfig.payload ?? '', null, 2));
    this.messages.set([]);
    this.messagesTruncated.set(false);
    this.status.set('idle');
    this.errorMessage.set(null);
    this.publishResult.set(null);
  });

  setBroker(broker: string) {
    this.configuration.update(config => ({...config, broker}));
  }

  setSecurityProtocol(value: string) {
    if (value !== 'PLAINTEXT' && value !== 'SSL' && value !== 'SASL_PLAINTEXT' && value !== 'SASL_SSL') return;
    const security_protocol = value as KafkaSecurityProtocol;
    this.configuration.update(config => ({
      ...config,
      security_protocol,
      ...(security_protocol.startsWith('SASL_') ? {} : {
        sasl_mechanism: null,
        sasl_plain_username: null,
        sasl_plain_password: null,
      }),
      ...(security_protocol.startsWith('SASL_') && !config.sasl_mechanism ? {sasl_mechanism: 'PLAIN'} : {}),
    }));
  }

  setSaslMechanism(value: string) {
    if (value === 'PLAIN' || value === 'SCRAM-SHA-256' || value === 'SCRAM-SHA-512') {
      this.configuration.update(config => ({...config, sasl_mechanism: value as KafkaSaslMechanism}));
    }
  }

  setSaslUsername(sasl_plain_username: string) {
    this.configuration.update(config => ({...config, sasl_plain_username}));
  }

  setSaslPassword(sasl_plain_password: string) {
    this.configuration.update(config => ({...config, sasl_plain_password}));
  }

  setTopic(topic: string) {
    this.configuration.update(config => ({...config, topic}));
  }

  setAction(action: string) {
    if (action === 'publish' || action === 'consume') {
      this.configuration.update(config => ({...config, action}));
      this.errorMessage.set(null);
      this.publishResult.set(null);
    }
  }

  setConsumerGroup(consumer_group: string) {
    this.configuration.update(config => ({...config, consumer_group}));
  }

  setOffset(offset: string) {
    if (offset === 'earliest' || offset === 'latest') {
      this.configuration.update(config => ({...config, offset}));
    }
  }

  setPayload(payload: string) {
    this.payloadText.set(payload);
    this.configuration.update(config => ({...config, payload}));
  }

  async saveConfiguration() {
    this.errorMessage.set(null);
    this.status.set('saving');
    try {
      await this.persistConfiguration();
      this.status.set('idle');
    } catch (error) {
      this.showError(error, 'request.kafka.errors.save');
    }
  }

  async publishMessage() {
    this.errorMessage.set(null);
    this.publishResult.set(null);
    this.status.set('publishing');
    try {
      const requestId = await this.persistConfiguration();
      const result = await firstValueFrom(this.kafkaService.publish(requestId, this.environmentSelection.selectedEnvironmentId()));
      this.publishResult.set(result);
      this.status.set('ended');
    } catch (error) {
      this.showError(error, 'request.kafka.errors.publish');
    }
  }

  async startConsuming() {
    this.stopConsume(false);
    const generation = ++this.consumeGeneration;
    this.errorMessage.set(null);
    this.publishResult.set(null);
    this.messages.set([]);
    this.messagesTruncated.set(false);
    this.status.set('starting');
    try {
      const requestId = await this.persistConfiguration();
      if (this.destroyed || generation !== this.consumeGeneration || requestId !== this.requestStore.id()) return;
      this.consumeSubscription = this.kafkaService.consume(requestId, this.environmentSelection.selectedEnvironmentId()).subscribe({
        next: frame => this.handleConsumeFrame(frame),
        error: error => {
          this.showError(error, 'request.kafka.errors.stream');
          this.consumeSubscription = null;
        },
        complete: () => {
          if (this.status() === 'running' || this.status() === 'starting') this.status.set('ended');
          this.consumeSubscription = null;
        },
      });
    } catch (error) {
      this.showError(error, 'request.kafka.errors.start');
    }
  }

  stopConsuming() {
    this.stopConsume(true);
  }

  ngOnDestroy() {
    this.destroyed = true;
    this.stopConsume(false);
  }

  private async persistConfiguration(): Promise<UUID> {
    const requestId = this.requestStore.id();
    if (!requestId) throw new LocalKafkaError('request.kafka.errors.request');
    const configuration = {...this.configuration(), payload: this.payloadText()};
    if (!configuration.broker.trim()) throw new LocalKafkaError('request.kafka.errors.broker');
    if (!configuration.topic.trim()) throw new LocalKafkaError('request.kafka.errors.topic');

    this.isSaving.set(true);
    try {
      const updatedRequest = await firstValueFrom(this.requestService.updateRequest(requestId, {kafka_config: configuration}));
      if (this.requestStore.id() === requestId) this.requestStore.update(updatedRequest);
      return requestId;
    } finally {
      this.isSaving.set(false);
    }
  }

  private handleConsumeFrame(frame: KafkaConsumeFrame) {
    if (frame.type === 'start') {
      this.status.set('running');
    } else if (frame.type === 'message') {
      const messages = [...this.messages(), frame];
      let totalText = messages.reduce((total, message) => total + message.value.length, 0);
      while (messages.length > MAX_MESSAGES || totalText > MAX_MESSAGE_TEXT) {
        totalText -= messages.shift()?.value.length ?? 0;
        this.messagesTruncated.set(true);
      }
      this.messages.set(messages);
    } else if (frame.type === 'error') {
      this.status.set('error');
      this.errorIsTranslationKey.set(false);
      this.errorMessage.set(frame.message);
    } else if (frame.type === 'end' && this.status() !== 'error') {
      this.status.set('ended');
    }
  }

  private stopConsume(updateStatus: boolean) {
    this.consumeGeneration++;
    this.consumeSubscription?.unsubscribe();
    this.consumeSubscription = null;
    if (updateStatus && (this.status() === 'starting' || this.status() === 'running')) {
      this.status.set('stopped');
    }
  }

  private showError(error: unknown, fallback: string) {
    const message = (error as {error?: {detail?: string}; message?: string})?.error?.detail
      || (error as {message?: string})?.message;
    this.errorIsTranslationKey.set(error instanceof LocalKafkaError || !message);
    this.errorMessage.set(message || fallback);
    this.status.set('error');
  }
}