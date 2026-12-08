import {Component, inject, signal} from '@angular/core';
import {ActivatedRoute, Router, RouterLink} from '@angular/router';
import {FormsModule} from '@angular/forms';
import {I18nPipe} from 'pipes/i18n.pipe';
import {KeyValueStoreService} from 'services/key-value-store.service';
import {WorkspaceService} from 'services/workspace';
import {Auth} from 'services/auth';
import {WorkspaceMember} from 'types/WorkspaceAccess';
import {
  ConfiguredKeyValueProviderId,
  ConsulStoreSettings,
  KeyValueEncoding,
  KeyValueOperation,
  KeyValueOperationResponse,
  KeyValueProvider,
  KeyValueStoreGrant,
  KeyValueStoreInstance,
  KeyValueStorePath,
  KeyValueStoreProviderSettings,
  KeyValueStoreTemplate,
  RedisStoreSettings,
  VaultStoreSettings,
} from 'types/KeyValueStore';
import {UUID} from 'types/UUID';
import {CollectionSelection} from 'components/workspace/collection/collection-selection.component';
import {GlobalSelectionStore} from 'stores/global-selection-store';

interface StoreForm {
  displayName: string;
  templateId: string;
  providerId: string;
  storeKind: 'kv' | 'secret';
  baseUrl: string;
  redisHost: string;
  redisPort: number;
  redisDatabase: number;
  redisUsername: string;
  redisTls: boolean;
  allowInsecureLoopback: boolean;
  datacenter: string;
  namespace: string;
  allowHttpLoopback: boolean;
  timeoutSeconds: number;
  mount: string;
  kvVersion: 1 | 2;
  credential: string;
  clearCredential: boolean;
  operations: KeyValueOperation[];
  paths: KeyValueStorePath[];
  grants: KeyValueStoreGrant[];
}

const supportedOperations: KeyValueOperation[] = ['get', 'set', 'delete', 'exists', 'list', 'health'];
const configuredProviderIds = new Set<ConfiguredKeyValueProviderId>(['consul', 'vault', 'openbao', 'redis']);

@Component({
  selector: 'app-key-value-stores',
  imports: [CollectionSelection, FormsModule, RouterLink, I18nPipe],
  templateUrl: './key-value-stores.component.html',
  styleUrl: './key-value-stores.component.scss',
})
export class KeyValueStoresComponent {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly storeService = inject(KeyValueStoreService);
  private readonly workspaceService = inject(WorkspaceService);
  private readonly auth = inject(Auth);
  private readonly globalSelectionStore = inject(GlobalSelectionStore);

  protected readonly workspaceId = signal<UUID | null>(null);
  protected readonly providers = signal<KeyValueProvider[]>([]);
  protected readonly templates = signal<KeyValueStoreTemplate[]>([]);
  protected readonly instances = signal<KeyValueStoreInstance[]>([]);
  protected readonly members = signal<WorkspaceMember[]>([]);
  protected readonly selectedInstance = signal<KeyValueStoreInstance | null>(null);
  protected readonly selectedPathId = signal<UUID | null>(null);
  protected readonly isLoading = signal(true);
  protected readonly isSaving = signal(false);
  protected readonly isExecuting = signal(false);
  protected readonly isFormOpen = signal(false);
  protected readonly errorKey = signal<string | null>(null);
  protected readonly connectionStatusKey = signal<string | null>(null);
  protected readonly operationErrorKey = signal<string | null>(null);
  protected readonly lastResult = signal<KeyValueOperationResponse | null>(null);
  protected readonly storeKey = signal('');
  protected readonly storeValue = signal('');
  protected readonly listPrefix = signal('');
  protected readonly listLimit = signal(100);
  protected readonly listCursor = signal<string | null>(null);
  protected readonly encoding = signal<KeyValueEncoding>('utf8');
  protected readonly ifVersion = signal('');
  protected readonly readVersion = signal('');
  protected readonly ttlSeconds = signal<number | null>(null);
  protected readonly supportedOperations = supportedOperations;
  protected form: StoreForm = this.emptyForm();
  protected editingInstanceId: UUID | null = null;

  constructor() {
    this.route.paramMap.subscribe(params => {
      const workspaceId = params.get('workspace_id');
      if (!workspaceId) {
        void this.router.navigate(['/workspace']);
        return;
      }
      this.globalSelectionStore.selectWorkspaceFromRoute(workspaceId);
      this.workspaceId.set(workspaceId);
      this.loadWorkspaceData(workspaceId);
    });
  }

  private emptyForm(): StoreForm {
    return {
      displayName: '',
      templateId: '',
      providerId: 'consul',
      storeKind: 'kv',
      baseUrl: '',
      redisHost: '',
      redisPort: 6379,
      redisDatabase: 0,
      redisUsername: '',
      redisTls: true,
      allowInsecureLoopback: false,
      datacenter: '',
      namespace: '',
      allowHttpLoopback: false,
      timeoutSeconds: 3,
      mount: 'secret',
      kvVersion: 2,
      credential: '',
      clearCredential: false,
      operations: ['get', 'set', 'delete', 'exists', 'health'],
      paths: [],
      grants: [],
    };
  }

  private loadWorkspaceData(workspaceId: UUID) {
    this.isLoading.set(true);
    this.errorKey.set(null);
    this.storeService.getProviders().subscribe({
      next: providers => this.providers.set(providers),
      error: () => this.providers.set([]),
    });
    this.storeService.getTemplates(workspaceId).subscribe({
      next: templates => this.templates.set(templates),
      error: () => this.templates.set([]),
    });
    this.workspaceService.getWorkspaceAccess(workspaceId).subscribe({
      next: members => this.members.set(members),
      error: () => this.members.set([]),
    });
    this.refreshInstances(workspaceId);
  }

  private refreshInstances(workspaceId = this.workspaceId()) {
    if (!workspaceId) return;
    this.storeService.getInstances(workspaceId).subscribe({
      next: instances => {
        this.instances.set(instances);
        const selected = instances.find(instance => instance.id === this.selectedInstance()?.id) ?? null;
        this.selectedInstance.set(selected);
        this.selectedPathId.set(selected?.selectedPathId ?? null);
        this.isLoading.set(false);
      },
      error: () => {
        this.errorKey.set('keyValueStore.errors.load');
        this.isLoading.set(false);
      },
    });
  }

  protected openCreate() {
    this.editingInstanceId = null;
    this.selectedInstance.set(null);
    this.selectedPathId.set(null);
    this.form = this.emptyForm();
    const firstProvider = this.configurableProviders()[0];
    if (firstProvider && !this.configurableProviders().some(provider => provider.id === this.form.providerId)) {
      this.onProviderChange(firstProvider.id);
    }
    this.isFormOpen.set(true);
    this.errorKey.set(null);
  }

  protected openEdit(instance: KeyValueStoreInstance) {
    if (!instance.canManage) return;
    this.editingInstanceId = instance.id;
    this.selectedInstance.set(instance);
    this.selectedPathId.set(instance.selectedPathId);
    this.form = {
      ...this.emptyForm(),
      displayName: instance.displayName,
      templateId: instance.templateId ?? '',
      providerId: instance.providerId,
      storeKind: instance.storeKind,
      baseUrl: instance.consul?.baseUrl ?? instance.vault?.baseUrl ?? '',
      redisHost: instance.redis?.host ?? '',
      redisPort: instance.redis?.port ?? 6379,
      redisDatabase: instance.redis?.database ?? 0,
      redisUsername: instance.redis?.username ?? '',
      redisTls: instance.redis?.tls ?? true,
      allowInsecureLoopback: instance.redis?.allowInsecureLoopback ?? false,
      datacenter: instance.consul?.datacenter ?? '',
      namespace: instance.consul?.namespace ?? instance.vault?.namespace ?? '',
      allowHttpLoopback: instance.consul?.allowHttpLoopback ?? instance.vault?.allowHttpLoopback ?? false,
      timeoutSeconds: instance.consul?.timeoutSeconds ?? instance.vault?.timeoutSeconds ?? 3,
      mount: instance.vault?.mount ?? 'secret',
      kvVersion: instance.vault?.kvVersion ?? 2,
      operations: instance.operations.filter(operation => instance.capabilities[operation]),
      paths: instance.paths.map(path => ({...path})),
      grants: this.grantsForForm(instance),
    };
    this.isFormOpen.set(true);
    this.errorKey.set(null);
  }

  private grantsForForm(instance: KeyValueStoreInstance): KeyValueStoreGrant[] {
    return this.members().flatMap(member => {
      const userId = member.user?.id;
      if (!userId || userId === this.auth.currentUser?.id) return [];
      const operations = (instance.grants?.[userId] ?? [])
        .filter(operation => instance.capabilities[operation]);
      return operations.length ? [{userId, operations: [...operations]}] : [];
    });
  }

  protected closeForm() {
    if (this.isSaving()) return;
    this.isFormOpen.set(false);
    this.errorKey.set(null);
  }

  protected onTemplateChange(templateId: string) {
    const template = this.templates().find(item => item.id === templateId);
    if (templateId && (!template || !this.isTemplateConfigurable(template))) {
      this.errorKey.set('keyValueStore.errors.providerUnsupported');
      return;
    }
    this.form.templateId = templateId;
    this.errorKey.set(null);
    if (!template) return;
    this.form.providerId = template.providerId;
    this.form.storeKind = template.storeKind;
    this.form.operations = [...template.operations];
  }

  protected onStoreKindChange(storeKind: 'kv' | 'secret') {
    if (this.form.providerId === 'redis') {
      this.form.storeKind = 'kv';
      this.form.operations = ['get', 'set', 'delete', 'exists', 'list', 'health'];
      return;
    }
    this.form.storeKind = storeKind;
    this.form.operations = storeKind === 'secret'
      ? ['get', 'health']
      : ['get', 'set', 'delete', 'exists', 'health'];
  }

  protected onProviderChange(providerId: string) {
    if (!this.isConfiguredProvider(providerId) || !this.configurableProviders().some(provider => provider.id === providerId)) {
      this.errorKey.set('keyValueStore.errors.providerUnsupported');
      return;
    }
    this.form.providerId = providerId;
    this.errorKey.set(null);
    if (providerId === 'redis') {
      this.form.storeKind = 'kv';
      this.form.operations = ['get', 'set', 'delete', 'exists', 'list', 'health'];
    } else {
      this.onStoreKindChange(providerId === 'consul' ? 'kv' : 'secret');
    }
  }

  protected toggleOperation(operation: KeyValueOperation, event: Event) {
    if (!this.canConfigureOperation(operation)) return;
    const checked = (event.target as HTMLInputElement).checked;
    this.form.operations = checked
      ? [...new Set([...this.form.operations, operation])]
      : this.form.operations.filter(item => item !== operation);
  }

  protected toggleGrant(userId: UUID, operation: KeyValueOperation, event: Event) {
    if (!this.canConfigureOperation(operation)) return;
    const checked = (event.target as HTMLInputElement).checked;
    const current = this.form.grants.find(grant => grant.userId === userId)?.operations ?? [];
    const operations = checked
      ? [...new Set([...current, operation])]
      : current.filter(item => item !== operation);
    this.form.grants = this.form.grants.filter(grant => grant.userId !== userId);
    if (operations.length) this.form.grants.push({userId, operations});
  }

  protected grantHas(userId: UUID, operation: KeyValueOperation): boolean {
    return this.form.grants.find(grant => grant.userId === userId)?.operations.includes(operation) ?? false;
  }

  protected addPath() {
    this.form.paths = [...this.form.paths, {id: this.newId(), name: '', basePath: ''}];
  }

  protected removePath(pathId: UUID) {
    this.form.paths = this.form.paths.filter(path => path.id !== pathId);
  }

  private newId(): UUID {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, character => {
      const random = Math.random() * 16 | 0;
      return (character === 'x' ? random : random & 0x3 | 0x8).toString(16);
    });
  }

  protected saveInstance() {
    const workspaceId = this.workspaceId();
    const template = this.selectedTemplate();
    if (!workspaceId || this.isSaving()) return;
    if (!this.form.displayName.trim()) {
      this.errorKey.set('keyValueStore.errors.nameRequired');
      return;
    }
    if (this.editingInstanceId && this.form.clearCredential && this.form.credential.trim()) {
      this.errorKey.set('keyValueStore.errors.credentialConflict');
      return;
    }
    if (!this.editingInstanceId && this.form.templateId && !template) {
      this.errorKey.set('keyValueStore.errors.templateUnavailable');
      return;
    }
    if (!this.editingInstanceId && template && !this.isTemplateConfigurable(template)) {
      this.errorKey.set('keyValueStore.errors.providerUnsupported');
      return;
    }
    const templateBacked = !!this.form.templateId;
    let providerSettings: KeyValueStoreProviderSettings | null = null;
    if (!templateBacked) {
      if (!this.isConfiguredProvider(this.form.providerId)) {
        this.errorKey.set('keyValueStore.errors.providerUnsupported');
        return;
      }
      if (this.form.providerId === 'redis') {
        if (!this.form.redisHost.trim()) {
          this.errorKey.set('keyValueStore.errors.endpointRequired');
          return;
        }
        if (!this.isValidRedisHost(this.form.redisHost)) {
          this.errorKey.set('keyValueStore.errors.redisHostInvalid');
          return;
        }
        const port = Number(this.form.redisPort);
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          this.errorKey.set('keyValueStore.errors.redisPortInvalid');
          return;
        }
        const database = Number(this.form.redisDatabase);
        if (!Number.isInteger(database) || database < 0 || database > 15) {
          this.errorKey.set('keyValueStore.errors.redisDatabaseInvalid');
          return;
        }
        if (this.form.redisUsername && !/^[A-Za-z0-9._-]{1,128}$/.test(this.form.redisUsername.trim())) {
          this.errorKey.set('keyValueStore.errors.redisUsernameInvalid');
          return;
        }
        if (!this.form.redisTls && (!this.form.allowInsecureLoopback || !this.isRedisLoopback(this.form.redisHost))) {
          this.errorKey.set('keyValueStore.errors.redisTransportInvalid');
          return;
        }
      } else {
        if (!this.form.baseUrl.trim()) {
          this.errorKey.set('keyValueStore.errors.endpointRequired');
          return;
        }
        if (!this.isValidProviderEndpoint(this.form.baseUrl, this.form.allowHttpLoopback)) {
          this.errorKey.set('keyValueStore.errors.endpointInvalid');
          return;
        }
      }
      const timeoutSeconds = Number(this.form.timeoutSeconds);
      if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0 || timeoutSeconds > 10) {
        this.errorKey.set('keyValueStore.errors.timeoutInvalid');
        return;
      }
      if (
        (this.form.providerId === 'vault' || this.form.providerId === 'openbao')
        && !this.isValidMount(this.form.mount)
      ) {
        this.errorKey.set('keyValueStore.errors.mountInvalid');
        return;
      }
      if (!this.editingInstanceId && this.form.storeKind === 'secret' && !this.form.credential.trim()) {
        this.errorKey.set('keyValueStore.errors.credentialRequired');
        return;
      }
      providerSettings = this.providerSettings();
      if (!providerSettings) {
        this.errorKey.set('keyValueStore.errors.providerUnsupported');
        return;
      }
    }
    const pathNames = this.form.paths.map(path => path.name.trim().toLocaleLowerCase());
    if (
      this.form.paths.some(path =>
        !path.name.trim()
        || path.basePath.startsWith('/')
        || path.basePath.includes('\\')
        || path.basePath.split('/').some(segment => segment === '.' || segment === '..'),
      )
      || new Set(pathNames).size !== pathNames.length
    ) {
      this.errorKey.set('keyValueStore.errors.invalidPaths');
      return;
    }
    this.isSaving.set(true);
    this.errorKey.set(null);
    const payload = {
      ...(this.editingInstanceId ? {} : {workspaceId, providerId: template?.providerId ?? this.form.providerId, storeKind: template?.storeKind ?? this.form.storeKind}),
      displayName: this.form.displayName.trim(),
      ...(this.editingInstanceId
        ? (templateBacked ? {} : providerSettings!)
        : (template ? {templateId: template.id} : providerSettings!)),
      ...(this.form.credential.trim() ? {credential: this.form.credential} : {}),
      ...(this.editingInstanceId
        ? {replaceCredential: !!this.form.credential.trim(), clearCredential: this.form.clearCredential}
        : {}),
      operations: this.form.operations,
      paths: this.form.paths.map(path => ({...path, name: path.name.trim(), basePath: path.basePath.trim()})),
      grants: this.form.grants,
    };
    const request = this.editingInstanceId
      ? this.storeService.updateInstance(this.editingInstanceId, payload)
      : this.storeService.createInstance(payload);
    request.subscribe({
      next: instance => {
        this.isSaving.set(false);
        this.isFormOpen.set(false);
        this.form.credential = '';
        this.selectedInstance.set(instance);
        this.instances.update(items => {
          const exists = items.some(item => item.id === instance.id);
          return exists ? items.map(item => item.id === instance.id ? instance : item) : [...items, instance];
        });
        this.selectedPathId.set(instance.selectedPathId);
        if (!this.editingInstanceId && instance.paths.length === 1) {
          this.selectPath(instance.paths[0].id);
        }
        this.editingInstanceId = null;
      },
      error: () => {
        this.isSaving.set(false);
        this.errorKey.set('keyValueStore.errors.save');
      },
    });
  }

  private consulSettings(): ConsulStoreSettings {
    return {
      baseUrl: this.form.baseUrl.trim(),
      datacenter: this.form.datacenter.trim() || null,
      namespace: this.form.namespace.trim() || null,
      allowHttpLoopback: this.form.allowHttpLoopback,
      timeoutSeconds: Number(this.form.timeoutSeconds),
    };
  }

  private vaultSettings(): VaultStoreSettings {
    return {
      baseUrl: this.form.baseUrl.trim(),
      mount: this.form.mount.trim(),
      kvVersion: this.form.kvVersion,
      namespace: this.form.namespace.trim() || null,
      allowHttpLoopback: this.form.allowHttpLoopback,
      timeoutSeconds: Number(this.form.timeoutSeconds),
    };
  }

  private redisSettings(): RedisStoreSettings {
    return {
      host: this.form.redisHost.trim().replace(/^\[|\]$/g, ''),
      port: Number(this.form.redisPort),
      database: Number(this.form.redisDatabase),
      username: this.form.redisUsername.trim() || null,
      tls: this.form.redisTls,
      allowInsecureLoopback: this.form.allowInsecureLoopback,
      timeoutSeconds: Number(this.form.timeoutSeconds),
    };
  }

  private isValidRedisHost(value: string): boolean {
    const host = value.trim().replace(/^\[|\]$/g, '');
    if (host.includes(':')) {
      if (!/^[\da-f:]+$/i.test(host)) return false;
      try {
        new URL(`https://[${host}]:6379`);
        return true;
      } catch {
        return false;
      }
    }
    const parts = host.split('.');
    return parts.length === 4
      && parts.every(part => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
  }

  private isRedisLoopback(value: string): boolean {
    const host = value.trim().replace(/^\[|\]$/g, '').toLowerCase();
    if (host.includes(':')) return /^(?:::1|(?:0*:){7}0*1)$/.test(host);
    return Number(host.split('.')[0]) === 127;
  }

  private isValidProviderEndpoint(value: string, allowHttpLoopback: boolean): boolean {
    const endpoint = value.trim();
    const match = endpoint.match(/^https?:\/\/(\[[\da-f:]+\]|(?:\d+\.){3}\d+)(?::(\d+))?\/?$/i);
    if (!match) return false;

    let url: URL;
    try {
      url = new URL(endpoint);
    } catch {
      return false;
    }
    if (
      !['http:', 'https:'].includes(url.protocol)
      || url.username
      || url.password
      || url.search
      || url.hash
      || !['', '/'].includes(url.pathname)
    ) {
      return false;
    }

    const rawHostname = match[1];
    const ipv4Parts = rawHostname.split('.');
    const isIpv4 = ipv4Parts.length === 4
      && ipv4Parts.every(part => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
    const ipv6 = rawHostname.startsWith('[') && rawHostname.endsWith(']')
      ? rawHostname.slice(1, -1)
      : '';
    const isIpv6 = !!ipv6 && /^[\da-f:]+$/i.test(ipv6) && ipv6.includes(':');
    if (!isIpv4 && !isIpv6) return false;

    if (url.protocol === 'http:') {
      const isIpv4Loopback = isIpv4 && Number(ipv4Parts[0]) === 127;
      const isIpv6Loopback = isIpv6 && /^(?:::1|(?:0*:){7}0*1)$/i.test(ipv6);
      if (!allowHttpLoopback || (!isIpv4Loopback && !isIpv6Loopback)) return false;
    }
    return true;
  }

  private isValidMount(value: string): boolean {
    const mount = value.trim();
    const normalized = mount.replace(/^\/+|\/+$/g, '');
    return mount.length > 0
      && mount.length <= 128
      && !!normalized
      && !normalized.includes('\\')
      && !normalized.split('/').some(segment => segment === '.' || segment === '..');
  }

  private providerSettings(): KeyValueStoreProviderSettings | null {
    if (this.form.providerId === 'consul') return {consul: this.consulSettings()};
    if (this.form.providerId === 'vault' || this.form.providerId === 'openbao') {
      return {vault: this.vaultSettings()};
    }
    if (this.form.providerId === 'redis') return {redis: this.redisSettings()};
    return null;
  }

  protected selectInstance(instance: KeyValueStoreInstance) {
    this.selectedInstance.set(instance);
    this.selectedPathId.set(instance.selectedPathId);
    if (!instance.capabilities.binaryValues) this.encoding.set('utf8');
    this.lastResult.set(null);
    this.listPrefix.set('');
    this.listCursor.set(null);
    this.readVersion.set('');
    this.ifVersion.set('');
    this.ttlSeconds.set(null);
    this.operationErrorKey.set(null);
    this.connectionStatusKey.set(null);
    this.isFormOpen.set(false);
  }

  protected selectPath(pathId: UUID | null) {
    const instance = this.selectedInstance();
    if (!instance || !pathId) {
      this.listCursor.set(null);
      this.lastResult.set(null);
      this.selectedPathId.set(null);
      if (instance) this.storeService.selectPath(instance.id, null).subscribe();
      return;
    }
    this.storeService.selectPath(instance.id, pathId).subscribe({
      next: () => {
        this.listCursor.set(null);
        this.lastResult.set(null);
        this.selectedPathId.set(pathId);
        this.selectedInstance.update(current => current ? {...current, selectedPathId: pathId} : null);
        this.instances.update(items => items.map(item => item.id === instance.id ? {...item, selectedPathId: pathId} : item));
      },
      error: () => this.operationErrorKey.set('keyValueStore.errors.pathSelection'),
    });
  }

  protected onListPrefixChange(prefix: string) {
    this.listPrefix.set(prefix);
    this.listCursor.set(null);
    this.lastResult.set(null);
  }

  protected restartList() {
    this.listCursor.set(null);
    this.execute('list');
  }

  protected listButtonLabelKey(): string {
    return this.listCursor()
      ? 'keyValueStore.list.nextPage'
      : 'keyValueStore.operations.list';
  }

  protected testConnection() {
    const instance = this.selectedInstance();
    if (!instance || this.isExecuting() || !this.canExecute('health')) return;
    this.isExecuting.set(true);
    this.connectionStatusKey.set(null);
    this.storeService.testConnection(instance.id).subscribe({
      next: result => {
        this.isExecuting.set(false);
        this.connectionStatusKey.set(result.healthy ? 'keyValueStore.connection.healthy' : 'keyValueStore.connection.unhealthy');
      },
      error: () => {
        this.isExecuting.set(false);
        this.connectionStatusKey.set('keyValueStore.errors.connection');
      },
    });
  }

  protected execute(operation: KeyValueOperation) {
    const instance = this.selectedInstance();
    if (!instance || this.isExecuting() || !this.canExecute(operation)) return;
    if (operation !== 'health' && instance.paths.length && !this.selectedPathId()) {
      this.operationErrorKey.set('keyValueStore.errors.pathRequired');
      return;
    }
    if (['get', 'set', 'delete', 'exists'].includes(operation) && !this.storeKey().trim()) {
      this.operationErrorKey.set('keyValueStore.errors.keyRequired');
      return;
    }
    if (operation === 'list') {
      const selectedPath = instance.paths.find(path => path.id === this.selectedPathId());
      if (!this.listPrefix() && !selectedPath?.basePath) {
        this.operationErrorKey.set('keyValueStore.errors.listPrefixRequired');
        return;
      }
      if (!Number.isInteger(this.listLimit()) || this.listLimit() < 1 || this.listLimit() > 1000) {
        this.operationErrorKey.set('keyValueStore.errors.listLimitInvalid');
        return;
      }
    }
    const ttlSeconds = operation === 'set' && instance.capabilities.ttl
      ? this.ttlSeconds()
      : null;
    if (ttlSeconds !== null && (
      !Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 31_536_000
    )) {
      this.operationErrorKey.set('keyValueStore.errors.ttlInvalid');
      return;
    }
    const cursor = operation === 'list' ? this.listCursor() : null;
    this.isExecuting.set(true);
    this.operationErrorKey.set(null);
    this.lastResult.set(null);
    this.storeService.execute({
      instanceId: instance.id,
      pathId: operation === 'health' ? null : this.selectedPathId(),
      operation,
      key: ['get', 'set', 'delete', 'exists'].includes(operation) ? this.storeKey().trim() : null,
      value: operation === 'set' ? this.storeValue() : null,
      options: {
        encoding: instance.capabilities.binaryValues ? this.encoding() : 'utf8',
        ...(operation === 'list' ? {
          prefix: this.listPrefix(),
          cursor,
          limit: this.listLimit(),
        } : {}),
        ...(operation === 'get' && instance.capabilities.versions && this.readVersion().trim()
          ? {version: this.readVersion().trim()}
          : {}),
        ...(operation === 'set' && instance.capabilities.conditionalWrite && this.ifVersion().trim()
          ? {ifVersion: this.ifVersion().trim()}
          : {}),
        ...(ttlSeconds !== null ? {ttlSeconds} : {}),
      },
    }).subscribe({
      next: result => {
        this.isExecuting.set(false);
        this.lastResult.set(result);
        if (operation === 'list') this.listCursor.set(result.result.nextCursor ?? null);
        if (result.result.value !== undefined && result.result.value !== null) {
          this.storeValue.set(result.result.value);
          this.encoding.set(result.result.encoding ?? this.encoding());
        }
        if (result.result.version) this.ifVersion.set(result.result.version);
      },
      error: error => {
        this.isExecuting.set(false);
        this.operationErrorKey.set(error?.error?.detail?.code === 'conflict'
          ? 'keyValueStore.errors.conflict'
          : 'keyValueStore.errors.operation');
      },
    });
  }

  protected deleteInstance() {
    const instance = this.selectedInstance();
    if (!instance || !instance.isOwner || this.isSaving()) return;
    this.isSaving.set(true);
    this.storeService.deleteInstance(instance.id).subscribe({
      next: () => {
        this.isSaving.set(false);
        this.instances.update(items => items.filter(item => item.id !== instance.id));
        this.selectedInstance.set(null);
        this.selectedPathId.set(null);
        this.lastResult.set(null);
      },
      error: () => {
        this.isSaving.set(false);
        this.errorKey.set('keyValueStore.errors.delete');
      },
    });
  }

  protected memberName(member: WorkspaceMember): string {
    return member.user?.name || member.user?.email || '';
  }

  protected isCurrentUser(userId: UUID | undefined): boolean {
    return !!userId && userId === this.auth.currentUser?.id;
  }

  protected canExecute(operation: KeyValueOperation): boolean {
    const instance = this.selectedInstance();
    return !!instance
      && instance.available
      && instance.capabilities[operation]
      && instance.operations.includes(operation);
  }

  protected hasSupportedProvider(): boolean {
    return this.configurableProviders().length > 0;
  }

  protected configurableProviders(): KeyValueProvider[] {
    return this.providers().filter(provider =>
      this.isConfiguredProvider(provider.id) && (provider.supported || provider.id === 'redis'),
    );
  }

  protected supportedProviders(): KeyValueProvider[] {
    return this.providers().filter(provider => this.isProviderSupportedInUi(provider));
  }

  protected isProviderSupportedInUi(provider: KeyValueProvider): boolean {
    return provider.supported && this.isConfiguredProvider(provider.id);
  }

  protected canEditConfiguration(instance: KeyValueStoreInstance): boolean {
    return instance.canManage && this.isConfiguredProvider(instance.providerId)
      && (instance.supported || instance.providerId === 'redis');
  }

  private isConfiguredProvider(providerId: string): providerId is ConfiguredKeyValueProviderId {
    return configuredProviderIds.has(providerId as ConfiguredKeyValueProviderId);
  }

  protected isTemplateConfigurable(template: KeyValueStoreTemplate): boolean {
    return this.isConfiguredProvider(template.providerId)
      && (template.supported || template.providerId === 'redis');
  }

  protected canConfigureOperation(operation: KeyValueOperation): boolean {
    if (this.isFormOpen() && this.form.providerId === 'redis') {
      return supportedOperations.includes(operation);
    }
    const instance = this.selectedInstance();
    if (instance) return instance.capabilities[operation];
    const template = this.selectedTemplate();
    if (template) return this.isTemplateConfigurable(template) && template.operations.includes(operation);
    return this.isConfiguredProvider(this.form.providerId)
      && supportedOperations.includes(operation)
      && (this.form.providerId === 'redis' || operation !== 'list');
  }

  protected operationLabelKey(operation: KeyValueOperation): string {
    return `keyValueStore.operations.${operation}`;
  }

  protected selectedTemplate(): KeyValueStoreTemplate | null {
    return this.templates().find(template => template.id === this.form.templateId) ?? null;
  }

  protected hasTemplateBackedConfiguration(): boolean {
    return !!this.form.templateId;
  }
}