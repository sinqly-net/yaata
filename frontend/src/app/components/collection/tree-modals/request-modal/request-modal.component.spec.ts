import {ComponentFixture, TestBed} from '@angular/core/testing';
import {RequestModalComponent} from './request-modal.component';
import {RequestService} from 'services/request.service';
import {provideHttpClient} from '@angular/common/http';
import {provideHttpClientTesting} from '@angular/common/http/testing';
import {of, throwError} from 'rxjs';
import {Request} from 'types/Request';
import {UUID} from 'types/UUID';
import {signal} from '@angular/core';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {WorkspaceCollaborationService} from 'services/workspace-collaboration.service';

describe('RequestModalComponent', () => {
  let component: RequestModalComponent;
  let fixture: ComponentFixture<RequestModalComponent>;
  let requestService: RequestService;
  const collaboration = {
    status: signal('connected'),
    canEdit: vi.fn(() => true),
    acquireLock: vi.fn(),
    releaseLock: vi.fn(),
    lockOwner: vi.fn(() => undefined),
  };

  beforeEach(async () => {
    collaboration.canEdit.mockReset().mockReturnValue(true);
    await TestBed.configureTestingModule({
      imports: [RequestModalComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        {provide: WorkspaceCollaborationService, useValue: collaboration},
        {provide: GlobalSelectionStore, useValue: {selectedCollection: signal(undefined)}},
      ],
    }).compileComponents();

    requestService = TestBed.inject(RequestService);
    fixture = TestBed.createComponent(RequestModalComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should be closed initially', () => {
    expect(component.isOpen()).toBe(false);
  });

  it('does not save while a parent resource is locked by another editor', () => {
    vi.spyOn(requestService, 'createRequest');
    collaboration.canEdit.mockReturnValue(false);
    component.openCreate('f-1' as UUID, []);
    component.name.set('Blocked');

    component.onSubmit();

    expect(requestService.createRequest).not.toHaveBeenCalled();
  });

  it('distinguishes validation, external and fallback errors', () => {
    component.openCreate('f-1' as UUID, [{id: 'f-1' as UUID, name: 'Folder'}]);
    component.onSubmit();
    expect(component.errorKey()).toBe('collection.request.nameRequired');

    vi.spyOn(requestService, 'createRequest')
      .mockReturnValueOnce(throwError(() => ({error: {detail: 'External detail'}})))
      .mockReturnValueOnce(throwError(() => ({})));
    component.name.set('Example');
    component.onSubmit();
    expect(component.errorMessage()).toBe('External detail');
    expect(component.errorKey()).toBeNull();

    component.onSubmit();
    expect(component.errorMessage()).toBeNull();
    expect(component.errorKey()).toBe('collection.request.createError');
  });

  it('should open in create mode and submit new request', () => {
    const mockCreated: Request = {
      id: 'r-new' as UUID,
      name: 'New Test Request',
      url: 'https://api.test.com',
      method: 'GET',
      headers: [],
      query_params: [],
      body: {},
      created_at: new Date(),
      updated_at: new Date()
    };

    vi.spyOn(requestService, 'createRequest').mockReturnValue(of(mockCreated));

    component.openCreate('f-1' as UUID, [{ id: 'f-1' as UUID, name: 'Folder 1' }]);
    expect(component.isOpen()).toBe(true);
    expect(component.mode()).toBe('create');

    component.name.set('New Test Request');
    component.url.set('https://api.test.com');

    let savedRequest: Request | null = null;
    component.saved.subscribe((r) => (savedRequest = r));

    component.onSubmit();
    expect(requestService.createRequest).toHaveBeenCalledWith({
      name: 'New Test Request',
      folder_id: 'f-1' as UUID,
      method: 'GET',
      request_type: 'http',
      url: 'https://api.test.com',
    });
    expect(savedRequest).toBe(mockCreated);
    expect(component.isOpen()).toBe(false);
  });

  it('creates a WebSocket request without changing the HTTP method defaults', () => {
    vi.spyOn(requestService, 'createRequest').mockReturnValue(of({} as Request));
    component.openCreate('f-1' as UUID, [{id: 'f-1' as UUID, name: 'Folder 1'}]);
    component.name.set('Socket');
    component.requestType.set('websocket');
    component.url.set('wss://echo.example.test');

    component.onSubmit();

    expect(requestService.createRequest).toHaveBeenCalledWith({
      name: 'Socket',
      folder_id: 'f-1' as UUID,
      method: 'GET',
      request_type: 'websocket',
      url: 'wss://echo.example.test',
    });
  });

  it('creates a Kafka request with an empty saved configuration', () => {
    vi.spyOn(requestService, 'createRequest').mockReturnValue(of({} as Request));
    component.openCreate('f-1' as UUID, [{id: 'f-1' as UUID, name: 'Folder 1'}]);
    component.name.set('Events');
    component.requestType.set('kafka');

    component.onSubmit();

    expect(requestService.createRequest).toHaveBeenCalledWith({
      name: 'Events',
      folder_id: 'f-1' as UUID,
      method: 'GET',
      request_type: 'kafka',
      url: '',
      kafka_config: {
        broker: '', topic: '', action: 'publish', consumer_group: '', offset: 'latest', payload: '',
        security_protocol: 'PLAINTEXT', sasl_mechanism: null, sasl_plain_username: null, sasl_plain_password: null,
      },
    });
  });

  it('creates an MQTT request with an empty saved configuration', () => {
    vi.spyOn(requestService, 'createRequest').mockReturnValue(of({} as Request));
    component.openCreate('f-1' as UUID, [{id: 'f-1' as UUID, name: 'Folder 1'}]);
    component.name.set('Messages');
    component.requestType.set('mqtt');

    component.onSubmit();

    expect(requestService.createRequest).toHaveBeenCalledWith({
      name: 'Messages',
      folder_id: 'f-1' as UUID,
      method: 'GET',
      request_type: 'mqtt',
      url: '',
      mqtt_config: {
        host: '', port: 1883, topic: '', action: 'publish', payload: '', qos: 0, tls: false, username: null, password: null,
      },
    });
  });

  it('should open in rename mode and submit rename', () => {
    const existing: Request = {
      id: 'r-1' as UUID,
      name: 'Old Name',
      url: 'https://api.test.com',
      method: 'POST',
      headers: [],
      query_params: [],
      body: {},
      created_at: new Date(),
      updated_at: new Date()
    };

    const mockUpdated: Request = {
      ...existing,
      name: 'Renamed Request'
    };

    vi.spyOn(requestService, 'updateRequest').mockReturnValue(of(mockUpdated));

    component.openRename(existing);
    expect(component.isOpen()).toBe(true);
    expect(component.mode()).toBe('rename');
    expect(component.name()).toBe('Old Name');

    component.name.set('Renamed Request');

    let savedRequest: Request | null = null;
    component.saved.subscribe((r) => (savedRequest = r));

    component.onSubmit();
    expect(requestService.updateRequest).toHaveBeenCalledWith('r-1' as UUID, {
      name: 'Renamed Request',
    });
    expect(savedRequest).toBe(mockUpdated);
    expect(component.isOpen()).toBe(false);
  });
});
