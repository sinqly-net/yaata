import {TestBed} from '@angular/core/testing';
import {provideHttpClient} from '@angular/common/http';
import {vi} from 'vitest';
import {ExecutionFrame, Requesting} from './requesting';
import {EnvironmentSelectionService} from 'services/environment-selection.service';

describe('Requesting streaming transport', () => {
  const request = {id: 'request-1', name: 'Test', created_at: new Date(), url: 'https://example.test', method: 'GET' as const, body: {}, headers: [], query_params: []};
  let service: Requesting;
  let source: ReadableStreamDefaultController<Uint8Array>;
  let cancelled = vi.fn(() => {});
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    cancelled = vi.fn(() => {});
    const body = new ReadableStream<Uint8Array>({start(controller) { source = controller; }, cancel() { cancelled(); }});
    fetchMock = vi.fn().mockResolvedValue(new Response(body, {status: 200}));
    vi.stubGlobal('fetch', fetchMock);
    TestBed.configureTestingModule({providers: [provideHttpClient(), {provide: EnvironmentSelectionService, useValue: {selectedEnvironmentId: () => 'env-1'}}]});
    service = TestBed.inject(Requesting);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('decodes split UTF-8 frames incrementally and includes session and CSRF credentials', async () => {
    document.cookie = 'csrf_token=test-token';
    const frames: ExecutionFrame[] = [];
    const complete = vi.fn();
    service.executeStreaming(request).subscribe({next: frame => frames.push(frame), complete});
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const options = fetchMock.mock.calls[0][1] as RequestInit;
    expect(options.credentials).toBe('include');
    expect(options.headers).toMatchObject({'X-CSRF-Token': 'test-token'});
    expect(JSON.parse(options.body as string).environment_id).toBe('env-1');
    const bytes = new TextEncoder().encode('{"type":"start","status_code":200,"headers":{}}\n{"type":"chunk","data":"Grüße"}\n');
    const split = bytes.indexOf(195) + 1;
    source.enqueue(bytes.slice(0, split));
    source.enqueue(bytes.slice(split));
    await vi.waitFor(() => expect(frames).toHaveLength(2));
    expect(frames[1]).toEqual({type: 'chunk', data: 'Grüße'});
    expect(complete).not.toHaveBeenCalled();
    source.enqueue(new TextEncoder().encode('{"type":"end"}\n'));
    await vi.waitFor(() => expect(complete).toHaveBeenCalled());
    document.cookie = 'csrf_token=; Max-Age=0';
  });

  it('aborts the fetch and cancels its reader when unsubscribed', async () => {
    const subscription = service.executeStreaming(request).subscribe();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await Promise.resolve();
    const signal = (fetchMock.mock.calls[0][1] as RequestInit).signal!;
    subscription.unsubscribe();
    expect(signal.aborted).toBe(true);
    await vi.waitFor(() => expect(cancelled).toHaveBeenCalled());
  });

  it('detects an incomplete stream instead of claiming success', async () => {
    const errors: Error[] = [];
    service.executeStreaming(request).subscribe({error: error => errors.push(error)});
    source.enqueue(new TextEncoder().encode('{"type":"start","status_code":200,"headers":{}}\n'));
    source.close();
    await vi.waitFor(() => expect(errors).toHaveLength(1));
    expect(errors[0].message).toContain('unvollständig');
  });
});