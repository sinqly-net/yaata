import {TestBed} from '@angular/core/testing';
import {provideHttpClient} from '@angular/common/http';
import {HttpTestingController, provideHttpClientTesting} from '@angular/common/http/testing';
import {vi} from 'vitest';
import {KafkaRequestService, KafkaConsumeFrame} from './kafka-request.service';
import {LanguageService} from 'services/language.service';

describe('KafkaRequestService', () => {
  let service: KafkaRequestService;
  let http: HttpTestingController;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    TestBed.configureTestingModule({providers: [provideHttpClient(), provideHttpClientTesting()]});
    service = TestBed.inject(KafkaRequestService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    vi.unstubAllGlobals();
  });

  it('parses incrementally delivered Kafka messages and a normal end frame', async () => {
    let controller: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({start(value) { controller = value; }});
    fetchMock = vi.fn().mockResolvedValue(new Response(body, {status: 200}));
    vi.stubGlobal('fetch', fetchMock);
    const frames: KafkaConsumeFrame[] = [];
    const completed = vi.fn();
    service.consume('request-1', 'environment-1').subscribe({next: frame => frames.push(frame), complete: completed});
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({id: 'request-1', environment_id: 'environment-1'});

    controller!.enqueue(new TextEncoder().encode('{"type":"start","topic":"events"}\n{"type":"message","value":"one","partition":0,"offset":1,"timestamp":null,"truncated":false}\n'));
    await vi.waitFor(() => expect(frames).toHaveLength(2));
    expect(completed).not.toHaveBeenCalled();
    controller!.enqueue(new TextEncoder().encode('{"type":"end"}\n'));
    controller!.close();

    await vi.waitFor(() => expect(completed).toHaveBeenCalled());
    expect(frames[1]).toMatchObject({type: 'message', value: 'one', offset: 1});
  });

  it('aborts the consume request when the subscriber unsubscribes', async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({cancel() { cancelled = true; }});
    fetchMock = vi.fn().mockResolvedValue(new Response(body, {status: 200}));
    vi.stubGlobal('fetch', fetchMock);
    const subscription = service.consume('request-1', null).subscribe();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await Promise.resolve();
    const signal = fetchMock.mock.calls[0][1].signal as AbortSignal;

    subscription.unsubscribe();

    expect(signal.aborted).toBe(true);
    await vi.waitFor(() => expect(cancelled).toBe(true));
  });

  it('localizes transport failures and preserves server error frames', async () => {
    const language = TestBed.inject(LanguageService);
    language.setLanguage('en');
    try {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(null, {status: 503})).mockResolvedValueOnce(
        new Response('{"type":"error","message":"Fehler vom Server"}\n', {status: 200}),
      ).mockResolvedValueOnce(
        new Response('{"type":"error","message":"The Kafka consumer limit has been reached"}\n', {status: 200}),
      ));
      const errors: Error[] = [];
      service.consume('request-1', null).subscribe({error: error => errors.push(error)});
      await vi.waitFor(() => expect(errors).toHaveLength(1));
      expect(errors[0].message).toBe('Kafka consume failed (HTTP 503).');
      const frames: KafkaConsumeFrame[] = [];
      await new Promise<void>((resolve, reject) => service.consume('request-1', null).subscribe({next: frame => frames.push(frame), error: reject, complete: resolve}));
      expect(frames).toEqual([{type: 'error', message: 'Fehler vom Server'}]);

      const translatedFrames: KafkaConsumeFrame[] = [];
      await new Promise<void>((resolve, reject) => service.consume('request-1', null).subscribe({next: frame => translatedFrames.push(frame), error: reject, complete: resolve}));
      expect(translatedFrames).toEqual([{type: 'error', message: 'The active Kafka consumer limit has been reached.'}]);
    } finally {
      language.setLanguage('de');
    }
  });
});