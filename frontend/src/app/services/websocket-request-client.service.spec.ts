import {TestBed} from '@angular/core/testing';
import {LanguageService} from 'services/language.service';
import {WebSocketRequestClientService} from './websocket-request-client.service';

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.CONNECTING;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  send = vi.fn();
  close = vi.fn((code?: number) => {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({code: code ?? 1000} as CloseEvent);
  });

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.({} as Event);
  }

  receive(value: unknown): void {
    this.onmessage?.({data: JSON.stringify(value)} as MessageEvent);
  }
}

describe('WebSocketRequestClientService', () => {
  let service: WebSocketRequestClientService;

  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeWebSocket);
    service = TestBed.runInInjectionContext(() => new WebSocketRequestClientService());
  });

  afterEach(() => {
    TestBed.inject(LanguageService).setLanguage('de');
    vi.unstubAllGlobals();
  });

  it('connects through the backend with the selected environment and relays text events', () => {
    service.connect('request-1', 'environment-1');
    const socket = FakeWebSocket.instances[0];

    expect(socket.url).toContain('/request/request-1/websocket');
    expect(socket.url).toContain('environment_id=environment-1');
    expect(service.status()).toBe('connecting');

    socket.open();
    expect(service.status()).toBe('connected');
    expect(service.send('hello')).toBe(true);
    expect(socket.send).toHaveBeenCalledWith(JSON.stringify({type: 'send', message: 'hello'}));

    socket.receive({type: 'message', message: 'echo: hello'});
    expect(service.messages().map(entry => [entry.direction, entry.message])).toEqual([
      ['sent', 'hello'],
      ['received', 'echo: hello'],
    ]);
  });

  it('closes the socket explicitly and ignores later events from it', () => {
    service.connect('request-1', null);
    const socket = FakeWebSocket.instances[0];
    service.disconnect();

    expect(socket.close).toHaveBeenCalledWith(1000, 'Client disconnected');
    expect(service.status()).toBe('disconnected');
    socket.receive({type: 'message', message: 'stale'});
    expect(service.messages()).toEqual([]);
  });

  it('surfaces server errors and unexpected connection closure', () => {
    service.connect('request-1', null);
    const socket = FakeWebSocket.instances[0];
    socket.receive({type: 'error', message: 'Zielserver nicht erreichbar'});
    expect(service.status()).toBe('error');
    expect(service.errorMessage()).toContain('Zielserver');

    service.disconnect();
    service.connect('request-2', null);
    FakeWebSocket.instances[1].onclose?.({code: 1006} as CloseEvent);
    expect(service.status()).toBe('disconnected');
    expect(service.errorMessage()).toContain('unerwartet geschlossen');
  });

  it('limits sent message size and bounds the in-memory message log', () => {
    service.connect('request-1', null);
    const socket = FakeWebSocket.instances[0];
    socket.open();

    expect(service.send('x'.repeat(1024 * 1024 + 1))).toBe(false);
    expect(service.send('a'.repeat(1024 * 1024))).toBe(true);
    expect(service.send('b'.repeat(1024 * 1024))).toBe(true);
    expect(service.send('c'.repeat(1024 * 1024))).toBe(true);
    expect(service.messages()).toHaveLength(2);
    expect(service.messages()[0].message[0]).toBe('b');
    expect(service.messages()[1].message[0]).toBe('c');
  });

  it('localizes fallback errors without changing server messages', () => {
    TestBed.inject(LanguageService).setLanguage('en');
    service.connect('request-1', null);
    const socket = FakeWebSocket.instances[0];
    socket.receive({type: 'error', message: 'Servermeldung'});
    expect(service.errorMessage()).toBe('Servermeldung');
    socket.receive({type: 'error', message: 'Connection to the target server could not be established.'});
    expect(service.errorMessage()).toBe('The connection to the target server could not be established.');
    socket.receive({type: 'closed', code: 4001});
    expect(service.errorMessage()).toBe('The target server closed the connection (4001).');
    socket.receive({type: 'closed', code: 4002, reason: 'Grund vom Server'});
    expect(service.errorMessage()).toBe('Grund vom Server');
  });
});