import {ComponentFixture, TestBed} from '@angular/core/testing';
import {ActivatedRoute, convertToParamMap, Router} from '@angular/router';
import {of, throwError} from 'rxjs';
import {vi} from 'vitest';
import {Auth} from 'services/auth';
import {KeyValueStoreService} from 'services/key-value-store.service';
import {WorkspaceService} from 'services/workspace';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {KeyValueOperationResponse, KeyValueStoreInstance} from 'types/KeyValueStore';
import {KeyValueStoresComponent} from './key-value-stores.component';

const storeInstance: KeyValueStoreInstance = {
  id: 'instance-1',
  providerId: 'consul',
  displayName: 'Development',
  storeKind: 'kv',
  workspaceId: 'workspace-1',
  templateId: null,
  consul: {baseUrl: 'https://10.2.3.4:8501', allowHttpLoopback: false, timeoutSeconds: 3},
  vault: null,
  redis: null,
  paths: [],
  selectedPathId: null,
  operations: ['get', 'set', 'delete', 'exists', 'health'],
  grants: {},
  capabilities: {
    get: true,
    set: true,
    delete: true,
    exists: true,
    list: false,
    health: true,
    ttl: false,
    versions: false,
    conditionalWrite: true,
    binaryValues: true,
    storeKind: 'kv',
  },
  hasCredential: false,
  isOwner: true,
  canManage: true,
  supported: true,
  available: true,
};

describe('KeyValueStoresComponent', () => {
  let fixture: ComponentFixture<KeyValueStoresComponent>;
  let storeService: any;
  let workspaceService: any;
  let routeSelection: any;
  let router: any;

  beforeEach(async () => {
    storeService = {
      getProviders: vi.fn(() => of([
        {id: 'consul', displayName: 'Consul', supported: true},
        {id: 'vault', displayName: 'Vault', supported: true},
        {id: 'openbao', displayName: 'OpenBao', supported: true},
        {id: 'redis', displayName: 'Redis', supported: true},
        {id: 'future-provider', displayName: 'Future Provider', supported: true},
      ])),
      getTemplates: vi.fn(() => of([])),
      getInstances: vi.fn(() => of([storeInstance])),
      createInstance: vi.fn(() => of(storeInstance)),
      updateInstance: vi.fn(() => of(storeInstance)),
      deleteInstance: vi.fn(() => of({deleted: true})),
      selectPath: vi.fn(() => of({selectedPathId: 'path-1'})),
      testConnection: vi.fn(() => of({healthy: true})),
      execute: vi.fn(() => of({
      instanceId: 'instance-1',
      operation: 'get',
      storeKind: 'kv',
      result: {found: true, value: 'ready', version: '4'},
      } satisfies KeyValueOperationResponse)),
    };
    workspaceService = {getWorkspaceAccess: vi.fn(() => of([]))};
    routeSelection = {selectWorkspaceFromRoute: vi.fn()};
    router = {navigate: vi.fn()};

    await TestBed.configureTestingModule({
      imports: [KeyValueStoresComponent],
      providers: [
        {provide: ActivatedRoute, useValue: {paramMap: of(convertToParamMap({workspace_id: 'workspace-1'}))}},
        {provide: Router, useValue: router},
        {provide: KeyValueStoreService, useValue: storeService},
        {provide: WorkspaceService, useValue: workspaceService},
        {provide: Auth, useValue: {currentUser: {id: 'user-1'}}},
        {provide: GlobalSelectionStore, useValue: routeSelection},
      ],
    })
      .overrideComponent(KeyValueStoresComponent, {set: {template: '<div></div>', imports: []}})
      .compileComponents();

    fixture = TestBed.createComponent(KeyValueStoresComponent);
    fixture.detectChanges();
  });

  it('loads the selected workspace data and registers the deep-linked workspace', () => {
    expect(routeSelection.selectWorkspaceFromRoute).toHaveBeenCalledWith('workspace-1');
    expect(storeService.getInstances).toHaveBeenCalledWith('workspace-1');
    expect(fixture.componentInstance['instances']()).toEqual([storeInstance]);
  });

  it('only offers providers with an implemented frontend configuration', () => {
    const component = fixture.componentInstance as any;

    expect(component.supportedProviders().map((provider: any) => provider.id)).toEqual([
      'consul', 'vault', 'openbao', 'redis',
    ]);
    expect(component.configurableProviders().map((provider: any) => provider.id)).toEqual([
      'consul', 'vault', 'openbao', 'redis',
    ]);
    expect(component.isTemplateConfigurable({providerId: 'redis', supported: true})).toBe(true);
    expect(component.isProviderSupportedInUi({id: 'redis', displayName: 'Redis', supported: true})).toBe(true);
    expect(component.isProviderSupportedInUi({
      id: 'future-provider', displayName: 'Future Provider', supported: true,
    })).toBe(false);
    expect(component.canEditConfiguration({
      ...storeInstance,
      providerId: 'future-provider',
    })).toBe(false);
  });

  it('does not save a provider without a matching frontend configuration', () => {
    const component = fixture.componentInstance as any;
    component.openCreate();
    component.form.providerId = 'future-provider';
    component.form.displayName = 'Future store';

    component.saveInstance();

    expect(storeService.createInstance).not.toHaveBeenCalled();
    expect(component.errorKey()).toBe('keyValueStore.errors.providerUnsupported');
  });

  it('creates a Redis connection with supported operations and secure settings', () => {
    const component = fixture.componentInstance as any;
    component.openCreate();
    component.onProviderChange('redis');
    component.form.displayName = 'Development Redis';
    component.form.redisHost = '10.2.3.6';
    component.form.redisPort = 6380;
    component.form.redisDatabase = 3;
    component.form.redisUsername = 'yaata-user';
    component.form.redisTls = true;
    component.form.credential = 'redis-password';
    expect(component.canConfigureOperation('get')).toBe(true);
    expect(component.canConfigureOperation('list')).toBe(true);

    component.saveInstance();

    expect(storeService.createInstance).toHaveBeenCalledWith(expect.objectContaining({
      providerId: 'redis',
      storeKind: 'kv',
      redis: {
        host: '10.2.3.6',
        port: 6380,
        database: 3,
        username: 'yaata-user',
        tls: true,
        allowInsecureLoopback: false,
        timeoutSeconds: 3,
      },
      credential: 'redis-password',
      operations: ['get', 'set', 'delete', 'exists', 'list', 'health'],
      grants: [],
    }));
  });

  it('requires TLS for non-loopback Redis and validates host literals', () => {
    const component = fixture.componentInstance as any;
    component.openCreate();
    component.onProviderChange('redis');
    component.form.displayName = 'Remote Redis';
    component.form.redisHost = 'redis.example.com';
    component.saveInstance();
    expect(component.errorKey()).toBe('keyValueStore.errors.redisHostInvalid');

    component.form.redisHost = '10.2.3.6';
    component.form.redisTls = false;
    component.form.allowInsecureLoopback = true;
    component.saveInstance();
    expect(component.errorKey()).toBe('keyValueStore.errors.redisTransportInvalid');
    expect(storeService.createInstance).not.toHaveBeenCalled();
  });

  it('executes bounded Redis list pages and uses the next opaque cursor', () => {
    const component = fixture.componentInstance as any;
    const redisInstance = {
      ...storeInstance,
      providerId: 'redis',
      redis: {
        host: '10.2.3.6', port: 6379, database: 0, username: null,
        tls: true, allowInsecureLoopback: false, timeoutSeconds: 3,
      },
      operations: ['get', 'list'],
      capabilities: {...storeInstance.capabilities, list: true},
    };
    storeService.execute
      .mockReturnValueOnce(of({
        instanceId: redisInstance.id,
        operation: 'list',
        storeKind: 'kv',
        result: {keys: ['app/a'], nextCursor: 'opaque-page-2'},
      }))
      .mockReturnValueOnce(of({
        instanceId: redisInstance.id,
        operation: 'list',
        storeKind: 'kv',
        result: {keys: ['app/b'], nextCursor: null},
      }));
    component.selectInstance(redisInstance);
    component.onListPrefixChange('app/');
    component.listLimit.set(25);

    component.execute('list');

    expect(storeService.execute).toHaveBeenLastCalledWith({
      instanceId: redisInstance.id,
      pathId: null,
      operation: 'list',
      key: null,
      value: null,
      options: {encoding: 'utf8', prefix: 'app/', cursor: null, limit: 25},
    });
    expect(component.listCursor()).toBe('opaque-page-2');
    component.execute('list');
    expect(storeService.execute).toHaveBeenLastCalledWith(expect.objectContaining({
      options: expect.objectContaining({cursor: 'opaque-page-2'}),
    }));
    expect(component.listCursor()).toBeNull();

    component.onListPrefixChange('other/');
    expect(component.listCursor()).toBeNull();
  });

  it('requires a list prefix at the provider root and validates page limits', () => {
    const component = fixture.componentInstance as any;
    const redisInstance = {
      ...storeInstance,
      providerId: 'redis',
      redis: {
        host: '10.2.3.6', port: 6379, database: 0, username: null,
        tls: true, allowInsecureLoopback: false, timeoutSeconds: 3,
      },
      operations: ['list'],
      capabilities: {...storeInstance.capabilities, list: true},
    };
    component.selectInstance(redisInstance);
    component.execute('list');
    expect(component.operationErrorKey()).toBe('keyValueStore.errors.listPrefixRequired');
    expect(storeService.execute).not.toHaveBeenCalled();

    component.onListPrefixChange('app/');
    component.listLimit.set(1001);
    component.execute('list');
    expect(component.operationErrorKey()).toBe('keyValueStore.errors.listLimitInvalid');
    expect(storeService.execute).not.toHaveBeenCalled();
  });

  it('allows owners to edit and execute supported Redis operations', () => {
    const component = fixture.componentInstance as any;
    const redisInstance = {
      ...storeInstance,
      providerId: 'redis',
      supported: true,
      available: true,
      consul: null,
      redis: {
        host: '192.0.2.20', port: 6379, database: 0, username: null,
        tls: true, allowInsecureLoopback: false, timeoutSeconds: 3,
      },
      operations: ['get', 'set', 'delete', 'exists', 'list', 'health'],
      capabilities: {
        ...storeInstance.capabilities,
        get: true, set: true, delete: true, exists: true, list: true, health: true,
      },
    };

    expect(component.canEditConfiguration(redisInstance)).toBe(true);
    component.selectInstance(redisInstance);
    expect(component.canExecute('get')).toBe(true);
    expect(component.canExecute('list')).toBe(true);
    expect(component.canConfigureOperation('get')).toBe(true);
    expect(component.canConfigureOperation('list')).toBe(true);
  });

  it('sends an operation with the selected instance and exposes the result', () => {
    const component = fixture.componentInstance as any;
    component.selectedInstance.set(storeInstance);
    component.storeKey.set('health/status');

    component.execute('get');

    expect(storeService.execute).toHaveBeenCalledWith({
      instanceId: 'instance-1',
      pathId: null,
      operation: 'get',
      key: 'health/status',
      value: null,
      options: {encoding: 'utf8'},
    });
    expect(component.lastResult()?.result.value).toBe('ready');
    expect(component.ifVersion()).toBe('4');
  });

  it('only sends version, conditional-write, and binary options enabled by capabilities', () => {
    const component = fixture.componentInstance as any;
    const limitedInstance = {
      ...storeInstance,
      capabilities: {
        ...storeInstance.capabilities,
        conditionalWrite: false,
        versions: false,
        binaryValues: false,
        ttl: false,
      },
    };
    component.selectInstance(limitedInstance);
    component.storeKey.set('health/status');
    component.readVersion.set('7');
    component.ifVersion.set('8');
    component.ttlSeconds.set(60);
    component.encoding.set('base64');

    component.execute('get');
    component.execute('set');

    expect(storeService.execute.mock.calls.map((call: any[]) => call[0].options)).toEqual([
      {encoding: 'utf8'},
      {encoding: 'utf8'},
    ]);
    expect(component.canConfigureOperation('list')).toBe(false);
  });

  it('sends an optional TTL only for a Redis SET and validates its bounds', () => {
    const component = fixture.componentInstance as any;
    const redisInstance = {
      ...storeInstance,
      providerId: 'redis',
      capabilities: {...storeInstance.capabilities, ttl: true, conditionalWrite: false},
    };
    component.selectInstance(redisInstance);
    component.storeKey.set('cache/item');
    component.ttlSeconds.set(90);

    component.execute('set');

    expect(storeService.execute).toHaveBeenLastCalledWith(expect.objectContaining({
      operation: 'set',
      options: {encoding: 'utf8', ttlSeconds: 90},
    }));

    component.ttlSeconds.set(31_536_001);
    component.execute('set');
    expect(component.operationErrorKey()).toBe('keyValueStore.errors.ttlInvalid');
    expect(storeService.execute).toHaveBeenCalledTimes(1);

    component.ttlSeconds.set(30);
    component.execute('get');
    expect(storeService.execute).toHaveBeenLastCalledWith(expect.objectContaining({
      operation: 'get',
      options: {encoding: 'utf8'},
    }));
  });

  it('does not send an unset TTL option for Redis SET', () => {
    const component = fixture.componentInstance as any;
    const redisInstance = {
      ...storeInstance,
      providerId: 'redis',
      capabilities: {...storeInstance.capabilities, ttl: true},
    };
    component.selectInstance(redisInstance);
    component.storeKey.set('cache/item');

    component.execute('set');

    expect(storeService.execute).toHaveBeenLastCalledWith(expect.objectContaining({
      operation: 'set',
      options: {encoding: 'utf8'},
    }));
  });

  it('clears the TTL input when switching to another store', () => {
    const component = fixture.componentInstance as any;
    const redisInstance = {
      ...storeInstance,
      providerId: 'redis',
      capabilities: {...storeInstance.capabilities, ttl: true},
    };
    component.selectInstance(redisInstance);
    component.ttlSeconds.set(120);

    component.selectInstance(storeInstance);

    expect(component.ttlSeconds()).toBeNull();
  });

  it('creates a personal connection with its operation and path configuration', () => {
    const component = fixture.componentInstance as any;
    component.openCreate();
    component.form.displayName = 'New Consul';
    component.form.baseUrl = 'https://10.2.3.4:8501';
    component.form.paths = [{id: 'path-1', name: 'API', basePath: 'services/api'}];

    component.saveInstance();

    expect(storeService.createInstance).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 'workspace-1',
      providerId: 'consul',
      displayName: 'New Consul',
      paths: [{id: 'path-1', name: 'API', basePath: 'services/api'}],
      operations: ['get', 'set', 'delete', 'exists', 'health'],
      grants: [],
    }));
    expect(component.selectedInstance()?.id).toBe('instance-1');
  });

  it('creates a Vault v2 secret connection with its provider-specific settings', () => {
    const component = fixture.componentInstance as any;
    component.openCreate();
    component.form.displayName = 'Vault secrets';
    component.form.providerId = 'vault';
    component.form.storeKind = 'secret';
    component.form.baseUrl = 'https://10.2.3.5:8200';
    component.form.mount = 'kv';
    component.form.kvVersion = 2;
    component.form.timeoutSeconds = 7;
    component.form.credential = 'vault-token';

    component.saveInstance();

    expect(storeService.createInstance).toHaveBeenCalledWith(expect.objectContaining({
      providerId: 'vault',
      storeKind: 'secret',
      vault: {
        baseUrl: 'https://10.2.3.5:8200',
        mount: 'kv',
        kvVersion: 2,
        namespace: null,
        allowHttpLoopback: false,
        timeoutSeconds: 7,
      },
    }));
  });

  it('rejects invalid endpoints and timeouts before calling the store API', () => {
    const component = fixture.componentInstance as any;
    component.openCreate();
    component.form.displayName = 'Invalid connection';
    component.form.baseUrl = 'https://store.example.com:8501';

    component.saveInstance();

    expect(storeService.createInstance).not.toHaveBeenCalled();
    expect(component.errorKey()).toBe('keyValueStore.errors.endpointInvalid');

    component.form.baseUrl = 'http://10.2.3.4:8501';
    component.saveInstance();

    expect(storeService.createInstance).not.toHaveBeenCalled();
    expect(component.errorKey()).toBe('keyValueStore.errors.endpointInvalid');

    component.form.baseUrl = 'http://127.0.0.1:8501';
    component.form.allowHttpLoopback = true;
    component.form.timeoutSeconds = 0.1;
    component.saveInstance();

    expect(storeService.createInstance).toHaveBeenCalledWith(expect.objectContaining({
      consul: expect.objectContaining({allowHttpLoopback: true, timeoutSeconds: 0.1}),
    }));

    component.openCreate();
    component.form.displayName = 'Invalid connection';
    component.form.baseUrl = 'https://10.2.3.4:8501';
    component.form.timeoutSeconds = 0;
    component.saveInstance();

    expect(storeService.createInstance).toHaveBeenCalledTimes(1);
    expect(component.errorKey()).toBe('keyValueStore.errors.timeoutInvalid');
  });

  it('rejects unsafe Vault mounts and requires credentials for a custom secret store', () => {
    const component = fixture.componentInstance as any;
    component.openCreate();
    component.form.displayName = 'Invalid Vault';
    component.form.providerId = 'vault';
    component.form.storeKind = 'secret';
    component.form.baseUrl = 'https://10.2.3.5:8200';
    component.form.mount = '../secret';
    component.form.credential = 'vault-token';

    component.saveInstance();

    expect(storeService.createInstance).not.toHaveBeenCalled();
    expect(component.errorKey()).toBe('keyValueStore.errors.mountInvalid');

    component.form.mount = 'secret';
    component.form.credential = '';
    component.saveInstance();

    expect(storeService.createInstance).not.toHaveBeenCalled();
    expect(component.errorKey()).toBe('keyValueStore.errors.credentialRequired');
  });

  it('rejects conflicting credential replacement and deletion locally', () => {
    const component = fixture.componentInstance as any;
    component.openEdit({...storeInstance, hasCredential: true});
    component.form.clearCredential = true;
    component.form.credential = 'new-token';

    component.saveInstance();

    expect(storeService.updateInstance).not.toHaveBeenCalled();
    expect(component.errorKey()).toBe('keyValueStore.errors.credentialConflict');
  });

  it('creates from an authorized template without posting provider settings', () => {
    const component = fixture.componentInstance as any;
    const template = {
      id: 'shared-vault',
      providerId: 'vault',
      displayName: 'Shared Vault',
      storeKind: 'secret',
      workspaceId: 'workspace-1',
      operations: ['get', 'health'],
      supported: true,
    };
    component.templates.set([template]);
    component.openCreate();
    component.form.displayName = 'Template-backed';
    component.onTemplateChange(template.id);

    component.saveInstance();

    expect(storeService.createInstance).toHaveBeenCalledWith(expect.objectContaining({
      templateId: template.id,
      providerId: template.providerId,
      storeKind: template.storeKind,
    }));
    expect(storeService.createInstance.mock.calls[0][0]).not.toHaveProperty('vault');
    expect(storeService.createInstance.mock.calls[0][0]).not.toHaveProperty('consul');
  });

  it('preserves a stored template link when its template is unavailable during editing', () => {
    const component = fixture.componentInstance as any;
    const linkedInstance = {
      ...storeInstance,
      providerId: 'vault',
      storeKind: 'secret',
      templateId: 'removed-template',
      consul: null,
      vault: {
        baseUrl: 'https://10.2.3.5:8200',
        mount: 'secret',
        kvVersion: 2,
        allowHttpLoopback: false,
        timeoutSeconds: 3,
      },
    };
    component.openEdit(linkedInstance);
    component.form.displayName = 'Renamed shared connection';

    component.saveInstance();

    expect(storeService.updateInstance).toHaveBeenCalledWith(linkedInstance.id, expect.objectContaining({
      displayName: 'Renamed shared connection',
    }));
    const payload = storeService.updateInstance.mock.calls[0][1];
    expect(payload).not.toHaveProperty('vault');
    expect(payload).not.toHaveProperty('consul');
    expect(payload).not.toHaveProperty('templateId');
    expect(payload).not.toHaveProperty('providerId');
  });

  it('tests a saved connection through the generic connection-test API', () => {
    const component = fixture.componentInstance as any;
    component.selectInstance(storeInstance);

    component.testConnection();

    expect(storeService.testConnection).toHaveBeenCalledWith(storeInstance.id);
    expect(component.connectionStatusKey()).toBe('keyValueStore.connection.healthy');
  });

  it('shows a localized generic save error without exposing server details', () => {
    const component = fixture.componentInstance as any;
    storeService.createInstance.mockReturnValueOnce(throwError(() => new Error('sensitive backend detail')));
    component.openCreate();
    component.form.displayName = 'Connection';
    component.form.baseUrl = 'https://10.2.3.4:8501';

    component.saveInstance();

    expect(component.errorKey()).toBe('keyValueStore.errors.save');
    expect(component.errorKey()).not.toContain('sensitive backend detail');
  });

  it('shows a localized load error when the instance request fails', () => {
    storeService.getInstances = vi.fn(() => throwError(() => new Error('server response')));
    const route = TestBed.inject(ActivatedRoute);
    (route as any).paramMap = of(convertToParamMap({workspace_id: 'workspace-1'}));
    const component = fixture.componentInstance as any;
    component['loadWorkspaceData']('workspace-1');

    expect(component.errorKey()).toBe('keyValueStore.errors.load');
    expect(component.errorKey()).not.toContain('server response');
  });
});