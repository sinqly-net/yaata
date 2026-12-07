import {TestBed} from '@angular/core/testing';
import {provideHttpClient} from '@angular/common/http';
import {MqttRequestService, MqttSubscribeFrame} from './mqtt-request.service';
import {UUID} from 'types/UUID';
import {LanguageService} from 'services/language.service';

describe('MqttRequestService', () => {
  let service: MqttRequestService;

  beforeEach(() => {
    TestBed.configureTestingModule({providers: [provideHttpClient()]});
    service = TestBed.inject(MqttRequestService);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('parses newline-delimited frames split across fetch chunks', async () => {
    const chunks = [
      '{"type":"start","topic":"events/#"}\n{"type":"message","topic":"events/#","payload":"hello",',
      '"qos":0,"retain":false,"truncated":false}\n{"type":"end"}\n',
    ];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    });
    const fetch = vi.fn().mockResolvedValue({ok: true, status: 200, body});
    vi.stubGlobal('fetch', fetch);
    const frames: MqttSubscribeFrame[] = [];

    await new Promise<void>((resolve, reject) => {
      service.subscribe('request-id' as UUID, null).subscribe({
        next: frame => frames.push(frame),
        error: reject,
        complete: resolve,
      });
    });

    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/mqtt/subscribe'), expect.objectContaining({
      method: 'POST',
      credentials: 'include',
      body: JSON.stringify({id: 'request-id', environment_id: null}),
    }));
    expect(frames).toEqual([
      {type: 'start', topic: 'events/#'},
      {type: 'message', topic: 'events/#', payload: 'hello', qos: 0, retain: false, truncated: false},
      {type: 'end'},
    ]);
  });

  it('aborts fetch and cancels the reader when unsubscribed', async () => {
    let requestSignal: AbortSignal | undefined;
    let streamCancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull() {},
      cancel() { streamCancelled = true; },
    });
    const fetch = vi.fn().mockImplementation((_url, options: RequestInit) => {
      requestSignal = options.signal as AbortSignal;
      return Promise.resolve({ok: true, status: 200, body});
    });
    vi.stubGlobal('fetch', fetch);
    const subscription = service.subscribe('request-id' as UUID, null).subscribe();
    await new Promise(resolve => setTimeout(resolve, 0));

    subscription.unsubscribe();
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(requestSignal?.aborted).toBe(true);
    expect(streamCancelled).toBe(true);
  });

  it('localizes invalid stream responses after a language change', async () => {
    const language = TestBed.inject(LanguageService);
    language.setLanguage('en');
    try {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"type":"invalid"}\n', {status: 200})));
      const errors: Error[] = [];
      service.subscribe('request-id', null).subscribe({error: error => errors.push(error)});
      await vi.waitFor(() => expect(errors).toHaveLength(1));
      expect(errors[0].message).toBe('Invalid MQTT streaming response.');
    } finally {
      language.setLanguage('de');
    }
  });

  it('translates known backend error frames while preserving unknown messages', async () => {
    const frames: MqttSubscribeFrame[] = [];
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response('{"type":"error","message":"MQTT subscription failed"}\n', {status: 200}))
      .mockResolvedValueOnce(new Response('{"type":"error","message":"Third-party broker error"}\n', {status: 200})));

    await new Promise<void>((resolve, reject) => service.subscribe('request-id', null).subscribe({
      next: frame => frames.push(frame), error: reject, complete: resolve,
    }));
    await new Promise<void>((resolve, reject) => service.subscribe('request-id', null).subscribe({
      next: frame => frames.push(frame), error: reject, complete: resolve,
    }));

    expect(frames).toEqual([
      {type: 'error', message: 'Das MQTT-Abonnement ist fehlgeschlagen.'},
      {type: 'error', message: 'Third-party broker error'},
    ]);
  });
});