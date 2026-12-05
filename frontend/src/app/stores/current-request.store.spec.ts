import {TestBed} from '@angular/core/testing';
import {Subject, of} from 'rxjs';
import {vi} from 'vitest';
import {CurrentRequestStore} from './current-request.store';
import {ExecutionFrame, Requesting} from 'services/requesting';
import {RequestHistory} from 'types/RequestHistory';
import {LanguageService} from 'services/language.service';

describe('CurrentRequestStore streaming', () => {
  let frames: Subject<ExecutionFrame>;
  let store: InstanceType<typeof CurrentRequestStore>;
  const request = {id: 'request-1', name: 'Test', created_at: new Date(), url: 'https://example.test', method: 'GET' as const, body: {}, headers: [], query_params: []};
  const history: RequestHistory = {id: 'history-1', ok: true, status: 200, status_text: 'OK', body: {ok: true}, request_id: 'request-1', created_at: new Date()};

  beforeEach(() => {
    frames = new Subject<ExecutionFrame>();
    TestBed.configureTestingModule({providers: [{provide: Requesting, useValue: {
      executeStreaming: vi.fn(() => frames), getHistory: vi.fn(() => of([history])),
    }}]});
    store = TestBed.inject(CurrentRequestStore);
    store.setRequest(request);
  });

  it('updates the live stream before completion, retains headers and bounds memory', () => {
    store.sendRequest();
    frames.next({type: 'start', status_code: 200, headers: {'content-type': 'text/event-stream'}});
    frames.next({type: 'chunk', data: 'data: first\n\n'});
    expect(store.isExecuting()).toBe(true);
    expect(store.stream()?.text).toBe('data: first\n\n');
    expect(store.stream()?.headers['content-type']).toBe('text/event-stream');
    frames.next({type: 'chunk', data: 'a'.repeat(300000)});
    expect(store.stream()?.text.length).toBe(256 * 1024);
    expect(store.stream()?.truncated).toBe(true);
    frames.next({type: 'end'});
    expect(store.stream()?.status).toBe('ended');
    expect(store.isExecuting()).toBe(false);
    expect(store.executionHistory()).toEqual([history]);
  });

  it('preserves ordinary results and old history without marking them as streams', () => {
    store.sendRequest();
    frames.next({type: 'result', result: {...history, id: 'history-2'}});
    expect(store.stream()).toBeNull();
    expect(store.result()?.id).toBe('history-2');
    expect(store.executionHistory().map(item => item.id)).toEqual(['history-2', 'history-1']);
    store.selectHistoryItem(history);
    expect(store.result()).toEqual(history);
  });

  it('marks a request stale until an explicit fresh version is selected', () => {
    store.markStale();
    expect(store.isStale()).toBe(true);

    store.setRequest({...request, url: 'https://updated.example.test'});

    expect(store.isStale()).toBe(false);
    expect(store.url()).toBe('https://updated.example.test');
  });

  it('distinguishes cancellation from errors and ignores stale events after switching requests', () => {
    store.sendRequest();
    frames.next({type: 'start', status_code: 200, headers: {}});
    store.cancelExecution();
    expect(store.stream()?.status).toBe('cancelled');
    expect(frames.observed).toBe(false);
    store.sendRequest();
    frames.next({type: 'start', status_code: 200, headers: {}});
    frames.next({type: 'error', message: 'Verbindung verloren'});
    expect(store.stream()?.status).toBe('error');
    expect(store.stream()?.error).toBe('Verbindung verloren');
    store.sendRequest();
    frames.next({type: 'start', status_code: 200, headers: {}});
    store.setRequest({...request, id: 'request-2'});
    expect(frames.observed).toBe(false);
    frames.next({type: 'chunk', data: 'stale'});
    expect(store.stream()).toBeNull();
  });

  it('reports an incomplete transport as an error while retaining received data', () => {
    store.sendRequest();
    frames.next({type: 'start', status_code: 200, headers: {}});
    frames.next({type: 'chunk', data: 'partial'});
    frames.error(new Error('Unvollständig'));
    expect(store.stream()?.text).toBe('partial');
    expect(store.stream()?.status).toBe('error');
    expect(store.isExecuting()).toBe(false);
  });

  it('localizes a missing transport error message', () => {
    const language = TestBed.inject(LanguageService);
    language.setLanguage('en');
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      store.sendRequest();
      frames.next({type: 'start', status_code: 200, headers: {}});
      frames.error({});
      expect(store.errorMessage()).toBe('The stream transfer failed.');
      expect(store.stream()?.error).toBe('The stream transfer failed.');
    } finally {
      consoleSpy.mockRestore();
      language.setLanguage('de');
    }
  });

  it('localizes the execution fallback without changing the original error', () => {
    const language = TestBed.inject(LanguageService);
    language.setLanguage('en');
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const originalError = {};
    try {
      store.sendRequest();
      frames.error(originalError);
      expect(store.errorMessage()).toBe('Error executing the request');
      expect(store.result()?.error).toBe(originalError);
    } finally {
      consoleSpy.mockRestore();
      language.setLanguage('de');
    }
  });
});