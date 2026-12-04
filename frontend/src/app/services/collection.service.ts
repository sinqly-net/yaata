import {inject, Injectable} from '@angular/core';
import {HttpClient} from '@angular/common/http';
import {Observable} from 'rxjs';
import {environment} from 'root/environments/environment';
import {CollectionAccess, CollectionAccessRights} from 'types/CollectionAccess';
import {Collection} from 'types/Collection';
import {CollectionEnvironment} from 'types/CollectionEnvironment';
import {UUID} from 'types/UUID';

export type CollectionItemType = 'folder' | 'request';

export interface CollectionReorderItem {
  item_type: CollectionItemType;
  item_id: UUID;
  target_parent_id: UUID | null;
  target_index: number;
}

@Injectable({providedIn: 'root'})
export class CollectionService {
  private http = inject(HttpClient);
  private backendUrl = environment.backend_url;

  createCollection(workspaceId: UUID, name: string): Observable<Collection> {
    return this.http.post<Collection>(
      `${this.backendUrl}/collection`,
      {workspace_id: workspaceId, name},
      {withCredentials: true}
    );
  }

  getEnvironments(collectionId: UUID): Observable<{environments: CollectionEnvironment[]}> {
    return this.http.get<{environments: CollectionEnvironment[]}>(
      `${this.backendUrl}/collection/${collectionId}/environments`,
      {withCredentials: true}
    );
  }

  updateEnvironments(collectionId: UUID, environments: CollectionEnvironment[]): Observable<{environments: CollectionEnvironment[]}> {
    return this.http.put<{environments: CollectionEnvironment[]}>(
      `${this.backendUrl}/collection/${collectionId}/environments`,
      {environments},
      {withCredentials: true}
    );
  }

  reorderItem(collectionId: UUID, item: CollectionReorderItem): Observable<{message: string}> {
    return this.http.post<{message: string}>(
      `${this.backendUrl}/collection/${collectionId}/reorder`,
      item,
      {withCredentials: true}
    );
  }

  shareCollection(collectionId: UUID, email: string, permissions: CollectionAccessRights = 'read'): Observable<CollectionAccess> {
    return this.http.post<CollectionAccess>(
      `${this.backendUrl}/collection/${collectionId}/share`,
      {
        email,
        permissions,
      },
      {
        withCredentials: true,
      }
    );
  }

  getCollectionAccess(collectionId: UUID): Observable<CollectionAccess[]> {
    return this.http.get<CollectionAccess[]>(
      `${this.backendUrl}/collection/${collectionId}/access`,
      {
        withCredentials: true,
      }
    );
  }

  revokeCollectionAccess(collectionId: UUID, userId: UUID): Observable<{message: string}> {
    return this.http.delete<{message: string}>(
      `${this.backendUrl}/collection/${collectionId}/access/${userId}`,
      {
        withCredentials: true,
      }
    );
  }
}
