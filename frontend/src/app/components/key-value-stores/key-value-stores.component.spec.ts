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
      'consul', 'vault', 'openbao',
    ]);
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
      },
    };
    component.selectInstance(limitedInstance);
    component.storeKey.set('health/status');
    component.readVersion.set('7');
    component.ifVersion.set('8');
    component.encoding.set('base64');

    component.execute('get');
    component.execute('set');

    expect(storeService.execute.mock.calls.map((call: any[]) => call[0].options)).toEqual([
      {encoding: 'utf8'},
      {encoding: 'utf8'},
    ]);
    expect(component.canConfigureOperation('list')).toBe(false);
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
        timeoutSeconds: 3,
      },
    }));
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