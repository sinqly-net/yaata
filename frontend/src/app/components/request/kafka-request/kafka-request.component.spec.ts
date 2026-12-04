import {ComponentFixture, TestBed} from '@angular/core/testing';
import {FormsModule} from '@angular/forms';
import {NO_ERRORS_SCHEMA, signal} from '@angular/core';
import {Subject, of} from 'rxjs';
import {vi} from 'vitest';
import {KafkaRequestComponent} from './kafka-request.component';
import {CurrentRequestStore} from 'stores/current-request.store';
import {KafkaRequestService} from 'services/kafka-request.service';
import {RequestService} from 'services/request.service';
import {EnvironmentSelectionService} from 'services/environment-selection.service';

describe('KafkaRequestComponent', () => {
  let fixture: ComponentFixture<KafkaRequestComponent>;
  let component: KafkaRequestComponent;
  let requestId: ReturnType<typeof signal<string>>;
  let requestConfig: ReturnType<typeof signal<any>>;
  let frames: Subject<any>;
  let consume: ReturnType<typeof vi.fn>;
  let updateRequest: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    requestId = signal('request-1');
    requestConfig = signal({broker: 'localhost:9092', topic: 'events', action: 'consume', consumer_group: '', offset: 'latest', payload: '', security_protocol: 'PLAINTEXT', sasl_mechanism: null, sasl_plain_username: null, sasl_plain_password: null});
    frames = new Subject();
    consume = vi.fn(() => frames);
    updateRequest = vi.fn((_id, payload) => of({id: requestId(), name: 'Events', kafka_config: payload.kafka_config}));
    await TestBed.configureTestingModule({
      imports: [KafkaRequestComponent],
      providers: [
        {provide: CurrentRequestStore, useValue: {id: requestId, request_type: signal('kafka'), kafka_config: requestConfig, name: signal('Events'), update: vi.fn()}},
        {provide: RequestService, useValue: {updateRequest}},
        {provide: KafkaRequestService, useValue: {consume, publish: vi.fn(() => of({topic: 'events', partition: 0, offset: 1}))}},
        {provide: EnvironmentSelectionService, useValue: {selectedEnvironmentId: () => 'environment-1'}},
      ],
    }).overrideComponent(KafkaRequestComponent, {set: {imports: [FormsModule], schemas: [NO_ERRORS_SCHEMA]}}).compileComponents();
    fixture = TestBed.createComponent(KafkaRequestComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('renders the saved Kafka configuration and live receive controls', () => {
    expect(component.configuration().broker).toBe('localhost:9092');
    expect(fixture.nativeElement.textContent).toContain('Live-Lesen starten');
    expect(fixture.nativeElement.textContent).toContain('Empfangene Nachrichten');
  });

  it('saves before consuming, shows incoming messages and aborts when stopped', async () => {
    await component.startConsuming();
    expect(updateRequest).toHaveBeenCalledWith('request-1', {kafka_config: expect.objectContaining({broker: 'localhost:9092', topic: 'events'})});
    expect(consume).toHaveBeenCalledWith('request-1', 'environment-1');
    frames.next({type: 'start', topic: 'events'});
    frames.next({type: 'message', value: '{"id":1}', partition: 0, offset: 4, timestamp: 1, truncated: false});
    fixture.detectChanges();
    expect(component.status()).toBe('running');
    expect(fixture.nativeElement.textContent).toContain('{"id":1}');

    component.stopConsuming();

    expect(frames.observed).toBe(false);
    expect(component.status()).toBe('stopped');
  });

  it('cancels the active stream and clears messages when the request changes', async () => {
    await component.startConsuming();
    frames.next({type: 'start', topic: 'events'});
    frames.next({type: 'message', value: 'old request', partition: 0, offset: 1, timestamp: null, truncated: false});

    requestConfig.set({...requestConfig(), topic: 'other-topic'});
    requestId.set('request-2');
    fixture.detectChanges();

    expect(frames.observed).toBe(false);
    expect(component.messages()).toEqual([]);
    expect(component.configuration().topic).toBe('other-topic');
  });

  it('shows SASL inputs for SASL protocols and clears them for non-SASL protocols', () => {
    component.setSecurityProtocol('SASL_SSL');
    component.setSaslUsername('${env.KAFKA_USER}');
    component.setSaslPassword('${env.KAFKA_PASSWORD}');
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('SASL-Benutzername');
    expect(component.configuration()).toMatchObject({
      security_protocol: 'SASL_SSL',
      sasl_mechanism: 'PLAIN',
      sasl_plain_username: '${env.KAFKA_USER}',
      sasl_plain_password: '${env.KAFKA_PASSWORD}',
    });

    component.setSecurityProtocol('SSL');

    expect(component.configuration()).toMatchObject({
      security_protocol: 'SSL',
      sasl_mechanism: null,
      sasl_plain_username: null,
      sasl_plain_password: null,
    });
  });
});