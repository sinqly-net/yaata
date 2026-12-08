import {UUID} from 'types/UUID';

export type KeyValueStoreKind = 'kv' | 'secret';
export type KeyValueOperation = 'get' | 'set' | 'delete' | 'exists' | 'list' | 'health';
export type KeyValueEncoding = 'utf8' | 'base64';
export type ConfiguredKeyValueProviderId = 'consul' | 'vault' | 'openbao' | 'redis';

export interface KeyValueProvider {
  id: string;
  displayName: string;
  supported: boolean;
}

export interface KeyValueStorePath {
  id: UUID;
  name: string;
  basePath: string;
}

export interface KeyValueStoreCapabilities {
  get: boolean;
  set: boolean;
  delete: boolean;
  exists: boolean;
  list: boolean;
  health: boolean;
  ttl: boolean;
  versions: boolean;
  conditionalWrite: boolean;
  binaryValues: boolean;
  storeKind: KeyValueStoreKind;
}

export interface ConsulStoreSettings {
  baseUrl: string;
  datacenter?: string | null;
  namespace?: string | null;
  allowHttpLoopback: boolean;
  timeoutSeconds: number;
}

export interface VaultStoreSettings {
  baseUrl: string;
  mount: string;
  kvVersion: 1 | 2;
  namespace?: string | null;
  allowHttpLoopback: boolean;
  timeoutSeconds: number;
}

export interface RedisStoreSettings {
  host: string;
  port: number;
  database: number;
  username: string | null;
  tls: boolean;
  allowInsecureLoopback: boolean;
  timeoutSeconds: number;
}

export type KeyValueStoreProviderSettings =
  | {consul: ConsulStoreSettings; vault?: never}
  | {vault: VaultStoreSettings; consul?: never}
  | {redis: RedisStoreSettings; consul?: never; vault?: never};

export interface KeyValueStoreInstance {
  id: UUID;
  providerId: string;
  displayName: string;
  storeKind: KeyValueStoreKind;
  workspaceId: UUID;
  templateId: string | null;
  consul: ConsulStoreSettings | null;
  vault: VaultStoreSettings | null;
  redis: RedisStoreSettings | null;
  paths: KeyValueStorePath[];
  selectedPathId: UUID | null;
  operations: KeyValueOperation[];
  grants: Record<UUID, KeyValueOperation[]>;
  capabilities: KeyValueStoreCapabilities;
  hasCredential: boolean;
  isOwner: boolean;
  canManage: boolean;
  supported: boolean;
  available: boolean;
}

export interface KeyValueStoreTemplate {
  id: string;
  providerId: string;
  displayName: string;
  storeKind: KeyValueStoreKind;
  workspaceId: UUID;
  operations: KeyValueOperation[];
  supported: boolean;
}

export interface KeyValueStoreGrant {
  userId: UUID;
  operations: KeyValueOperation[];
}

export interface KeyValueOperationResult {
  found?: boolean | null;
  exists?: boolean | null;
  deleted?: boolean | null;
  value?: string | null;
  encoding?: KeyValueEncoding | null;
  contentType?: string | null;
  version?: string | null;
  healthy?: boolean | null;
  keys?: string[];
  nextCursor?: string | null;
}

export interface KeyValueOperationResponse {
  instanceId: UUID;
  operation: KeyValueOperation;
  storeKind: KeyValueStoreKind;
  result: KeyValueOperationResult;
}

export interface KeyValueOperationRequest {
  instanceId: UUID;
  pathId?: UUID | null;
  operation: KeyValueOperation;
  key?: string | null;
  value?: string | null;
  options?: {
    ifVersion?: string | null;
    ttlSeconds?: number | null;
    contentType?: string | null;
    encoding?: KeyValueEncoding;
    prefix?: string | null;
    cursor?: string | null;
    limit?: number | null;
    version?: string | null;
  };
}