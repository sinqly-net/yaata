import {ComponentFixture, TestBed} from '@angular/core/testing';
import {signal} from '@angular/core';
import {of} from 'rxjs';
import {WebSocketRequestComponent} from './websocket-request.component';
import {WebSocketRequestClientService} from 'services/websocket-request-client.service';
import {CurrentRequestStore} from 'stores/current-request.store';
import {EnvironmentSelectionService} from 'services/environment-selection.service';
import {RequestService} from 'services/request.service';
import {Request} from 'types/Request';

class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static instances: FakeSocket[] = [];
  readyState = FakeSocket.CONNECTING;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  close = vi.fn();
  send = vi.fn();

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }
}

describe('WebSocketRequestComponent', () => {
  let fixture: ComponentFixture<WebSocketRequestComponent>;
  let component: WebSocketRequestComponent;
  let requestId: ReturnType<typeof signal<string>>;
  let requestStore: Record<string, any>;
  let requestService: {updateRequest: ReturnType<typeof vi.fn>};
  let client: WebSocketRequestClientService;

  beforeEach(async () => {
    FakeSocket.instances = [];
    requestId = signal('request-1');
    requestStore = {
      id: requestId,
      name: signal('Socket request'),
      url: signal('wss://echo.example.test/socket'),
      headers: signal([{key: 'Authorization', value: 'Bearer ${env.TOKEN}'}]),
      update: vi.fn(),
    };
    requestService = {
      updateRequest: vi.fn(() => of({
        id: 'request-1',
        request_type: 'websocket',
        name: 'Socket request',
        url: 'wss://echo.example.test/socket',
        method: 'GET',
        headers: [],
        query_params: [],
        body: null,
        created_at: new Date(),
      } as Request)),
    };
    vi.stubGlobal('WebSocket', FakeSocket);

    await TestBed.configureTestingModule({
      imports: [WebSocketRequestComponent],
      providers: [
        {provide: CurrentRequestStore, useValue: requestStore},
        {provide: EnvironmentSelectionService, useValue: {selectedEnvironmentId: () => 'environment-1'}},
        {provide: RequestService, useValue: requestService},
      ],
    }).overrideComponent(WebSocketRequestComponent, {set: {template: '', imports: []}}).compileComponents();

    fixture = TestBed.createComponent(WebSocketRequestComponent);
    component = fixture.componentInstance;
    client = fixture.debugElement.injector.get(WebSocketRequestClientService);
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    vi.unstubAllGlobals();
  });

  it('saves the configured URL and headers before connecting, then disconnects on request change', async () => {
    await component.connect();

    expect(requestService.updateRequest).toHaveBeenCalledWith('request-1', {
      url: 'wss://echo.example.test/socket',
      headers: [{key: 'Authorization', value: 'Bearer ${env.TOKEN}'}],
    });
    expect(requestStore['update']).toHaveBeenCalled();
    expect(client.status()).toBe('connecting');

    requestId.set('request-2');
    fixture.detectChanges();
    expect(client.status()).toBe('disconnected');
    expect(FakeSocket.instances[0].close).toHaveBeenCalledWith(1000, 'Client disconnected');
  });
});