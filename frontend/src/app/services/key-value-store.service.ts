import {inject, Injectable} from '@angular/core';
import {HttpClient} from '@angular/common/http';
import {Observable} from 'rxjs';
import {environment} from 'root/environments/environment';
import {
  KeyValueOperationRequest,
  KeyValueOperationResponse,
  KeyValueProvider,
  KeyValueStoreGrant,
  KeyValueStoreInstance,
  KeyValueStorePath,
  KeyValueStoreTemplate,
  VaultStoreSettings,
} from 'types/KeyValueStore';
import {UUID} from 'types/UUID';

export interface KeyValueStoreInstancePayload {
  workspaceId?: UUID;
  providerId?: string;
  displayName: string;
  storeKind?: 'kv' | 'secret';
  templateId?: string | null;
  consul?: {
    baseUrl: string;
    datacenter?: string | null;
    namespace?: string | null;
    allowHttpLoopback: boolean;
    timeoutSeconds: number;
  };
  vault?: VaultStoreSettings;
  credential?: string;
  replaceCredential?: boolean;
  clearCredential?: boolean;
  operations: KeyValueStoreInstance['operations'];
  paths: KeyValueStorePath[];
  grants: KeyValueStoreGrant[];
}

@Injectable({providedIn: 'root'})
export class KeyValueStoreService {
  private readonly http = inject(HttpClient);
  private readonly backendUrl = environment.backend_url;
  private readonly requestOptions = {withCredentials: true};

  getProviders(): Observable<KeyValueProvider[]> {
    return this.http.get<KeyValueProvider[]>(`${this.backendUrl}/kv/providers`, this.requestOptions);
  }

  getTemplates(workspaceId: UUID): Observable<KeyValueStoreTemplate[]> {
    return this.http.get<KeyValueStoreTemplate[]>(
      `${this.backendUrl}/kv/templates`,
      {...this.requestOptions, params: {workspaceId}},
    );
  }

  getInstances(workspaceId: UUID): Observable<KeyValueStoreInstance[]> {
    return this.http.get<KeyValueStoreInstance[]>(
      `${this.backendUrl}/kv/instances`,
      {...this.requestOptions, params: {workspaceId}},
    );
  }

  createInstance(payload: KeyValueStoreInstancePayload): Observable<KeyValueStoreInstance> {
    return this.http.post<KeyValueStoreInstance>(`${this.backendUrl}/kv/instances`, payload, this.requestOptions);
  }

  updateInstance(instanceId: UUID, payload: KeyValueStoreInstancePayload): Observable<KeyValueStoreInstance> {
    return this.http.put<KeyValueStoreInstance>(
      `${this.backendUrl}/kv/instances/${instanceId}`,
      payload,
      this.requestOptions,
    );
  }

  deleteInstance(instanceId: UUID): Observable<{deleted: boolean}> {
    return this.http.delete<{deleted: boolean}>(
      `${this.backendUrl}/kv/instances/${instanceId}`,
      this.requestOptions,
    );
  }

  selectPath(instanceId: UUID, selectedPathId: UUID | null): Observable<{selectedPathId: UUID | null}> {
    return this.http.put<{selectedPathId: UUID | null}>(
      `${this.backendUrl}/kv/instances/${instanceId}/selection`,
      {selectedPathId},
      this.requestOptions,
    );
  }

  testConnection(instanceId: UUID): Observable<{healthy: boolean}> {
    return this.http.post<{healthy: boolean}>(
      `${this.backendUrl}/kv/instances/${instanceId}/test`,
      {},
      this.requestOptions,
    );
  }

  execute(request: KeyValueOperationRequest): Observable<KeyValueOperationResponse> {
    return this.http.post<KeyValueOperationResponse>(
      `${this.backendUrl}/kv/operations`,
      request,
      this.requestOptions,
    );
  }
}