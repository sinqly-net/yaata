import {ComponentFixture, TestBed} from '@angular/core/testing';
import {NO_ERRORS_SCHEMA, signal} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {Observable, of, Subject} from 'rxjs';
import {MqttRequestComponent} from './mqtt-request.component';
import {CurrentRequestStore} from 'stores/current-request.store';
import {EnvironmentSelectionService} from 'services/environment-selection.service';
import {MqttRequestService, MqttSubscribeFrame} from 'services/mqtt-request.service';
import {RequestService} from 'services/request.service';
import {MqttRequestConfig, Request} from 'types/Request';
import {UUID} from 'types/UUID';
import {I18nPipe} from 'pipes/i18n.pipe';
import {LanguageService} from 'services/language.service';

const CONFIG: MqttRequestConfig = {
  host: 'mqtt.example.test', port: 1883, topic: 'events/test', action: 'subscribe', payload: '',
  qos: 0, tls: false, username: null, password: null,
};

describe('MqttRequestComponent', () => {
  let fixture: ComponentFixture<MqttRequestComponent>;
  let component: MqttRequestComponent;
  let requestStore: {
    id: ReturnType<typeof signal<UUID>>;
    request_type: ReturnType<typeof signal<'mqtt'>>;
    mqtt_config: ReturnType<typeof signal<MqttRequestConfig | null>>;
    name: ReturnType<typeof signal<string>>;
    update: ReturnType<typeof vi.fn>;
  };
  let requestService: {updateRequest: ReturnType<typeof vi.fn>};
  let mqttService: {publish: ReturnType<typeof vi.fn>; subscribe: ReturnType<typeof vi.fn>};
  let stream: Subject<MqttSubscribeFrame>;

  beforeEach(async () => {
    requestStore = {
      id: signal('mqtt-request' as UUID),
      request_type: signal('mqtt'),
      mqtt_config: signal({...CONFIG}),
      name: signal('MQTT request'),
      update: vi.fn(),
    };
    requestService = {updateRequest: vi.fn().mockReturnValue(of({id: 'mqtt-request'} as Request))};
    stream = new Subject<MqttSubscribeFrame>();
    mqttService = {
      publish: vi.fn().mockReturnValue(of({topic: 'events/test', qos: 0})),
      subscribe: vi.fn().mockReturnValue(stream as Observable<MqttSubscribeFrame>),
    };

    await TestBed.configureTestingModule({
      imports: [MqttRequestComponent],
      providers: [
        {provide: CurrentRequestStore, useValue: requestStore},
        {provide: RequestService, useValue: requestService},
        {provide: MqttRequestService, useValue: mqttService},
        {provide: EnvironmentSelectionService, useValue: {selectedEnvironmentId: signal(null)}},
      ],
    }).overrideComponent(MqttRequestComponent, {set: {imports: [FormsModule, I18nPipe], schemas: [NO_ERRORS_SCHEMA]}}).compileComponents();

    TestBed.inject(LanguageService).setLanguage('de');
    fixture = TestBed.createComponent(MqttRequestComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => TestBed.inject(LanguageService).setLanguage('de'));

  it('loads the saved configuration and saves edits before publishing', async () => {
    expect(component.configuration()).toEqual(CONFIG);
    component.setPayload('{"value":1}');

    await component.publishMessage();

    expect(requestService.updateRequest).toHaveBeenCalledWith('mqtt-request', {
      mqtt_config: {...CONFIG, payload: '{"value":1}'},
    });
    expect(requestStore.update).toHaveBeenCalledWith({id: 'mqtt-request'});
    expect(mqttService.publish).toHaveBeenCalledWith('mqtt-request', null);
    expect(component.publishResult()).toEqual({topic: 'events/test', qos: 0});
  });

  it('saves the selected qos value with the MQTT request', async () => {
    component.setQos(2);

    await component.saveConfiguration();

    expect(requestService.updateRequest).toHaveBeenCalledWith('mqtt-request', {
      mqtt_config: {...CONFIG, qos: 2},
    });
    expect(component.configuration().qos).toBe(2);
  });

  it('saves username and password as environment references', async () => {
    component.setUsername('${env.MQTT_USER}');
    component.setPassword('${env.MQTT_PASSWORD}');

    await component.saveConfiguration();

    expect(requestService.updateRequest).toHaveBeenCalledWith('mqtt-request', {
      mqtt_config: {...CONFIG, username: '${env.MQTT_USER}', password: '${env.MQTT_PASSWORD}'},
    });
  });

  it('warns when credentials are configured without TLS', () => {
    component.setUsername('${env.MQTT_USER}');
    component.setPassword('${env.MQTT_PASSWORD}');
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('Ohne TLS werden Credentials und MQTT-Nachrichten unverschlüsselt übertragen');
  });

  it('displays live messages and unsubscribes when stopped', async () => {
    await component.startSubscription();
    expect(stream.observed).toBe(true);
    stream.next({type: 'start', topic: 'events/test'});
    stream.next({type: 'message', topic: 'events/test', payload: 'hello', qos: 0, retain: false, truncated: false});
    expect(component.status()).toBe('running');
    expect(component.messages()).toHaveLength(1);
    expect(component.messages()[0].payload).toBe('hello');

    component.stopSubscription();

    expect(stream.observed).toBe(false);
    expect(component.status()).toBe('stopped');
  });

  it('unsubscribes on component destruction', async () => {
    await component.startSubscription();
    expect(stream.observed).toBe(true);

    fixture.destroy();

    expect(stream.observed).toBe(false);
  });

  it('reloads configuration when the selected request changes', () => {
    requestStore.id.set('another-request' as UUID);
    requestStore.mqtt_config.set({...CONFIG, topic: 'another/topic'});
    fixture.detectChanges();

    expect(component.configuration().topic).toBe('another/topic');
    expect(component.messages()).toEqual([]);
  });

  it('updates local errors in the selected language without translating broker errors', async () => {
    component.setHost('');
    await component.saveConfiguration();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toBe('Bitte gib einen MQTT-Broker-Host an.');

    TestBed.inject(LanguageService).setLanguage('en');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toBe('Please enter an MQTT broker host.');

    component.setHost('mqtt.example.test');
    await component.startSubscription();
    stream.next({type: 'error', message: 'request.mqtt.errors.host'});
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toBe('request.mqtt.errors.host');
  });

  it('interpolates the published topic and qos without translating the topic', async () => {
    TestBed.inject(LanguageService).setLanguage('en');
    component.setAction('publish');
    await component.publishMessage();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Published to events/test (QoS 0)');
  });
});