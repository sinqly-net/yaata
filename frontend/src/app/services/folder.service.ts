import {inject, Injectable} from '@angular/core';
import {HttpClient} from '@angular/common/http';
import {firstValueFrom, Observable} from 'rxjs';
import {environment} from 'root/environments/environment';
import {Folder} from 'types/Folder';
import {UUID} from 'types/UUID';
import {OpenApiOperation, parseOpenApiSpec} from 'utils/openapi';
import {injectServiceTranslations} from 'services/service-translations';

export interface CreateFolderPayload {
  name: string;
  collection_id?: UUID;
  parent_id?: UUID;
}

export interface UpdateFolderPayload {
  name: string;
}

export interface OpenApiSyncReport {
  created: number;
  updated: number;
  unchanged: number;
}

@Injectable({
  providedIn: 'root'
})
export class FolderService {
  private readonly http = inject(HttpClient);
  private readonly translate = injectServiceTranslations();
  private readonly backendUrl = environment.backend_url;

  createFolder(payload: CreateFolderPayload): Observable<Folder> {
    return this.http.post<Folder>(`${this.backendUrl}/folder`, payload, {
      withCredentials: true
    });
  }

  updateFolder(folderId: UUID, payload: UpdateFolderPayload): Observable<Folder> {
    return this.http.put<Folder>(`${this.backendUrl}/folder/${folderId}`, payload, {
      withCredentials: true
    });
  }

  deleteFolder(folderId: UUID): Observable<{ message: string; id: UUID }> {
    return this.http.delete<{ message: string; id: UUID }>(`${this.backendUrl}/folder/${folderId}`, {
      withCredentials: true
    });
  }

  dissolveFolder(folderId: UUID): Observable<{ message: string; id: UUID }> {
    return this.http.post<{ message: string; id: UUID }>(`${this.backendUrl}/folder/${folderId}/dissolve`, {}, {
      withCredentials: true
    });
  }

  linkOpenApi(folderId: UUID, url: string): Observable<Folder> {
    return this.http.put<Folder>(`${this.backendUrl}/folder/${folderId}/openapi`, {url}, {
      withCredentials: true
    });
  }

  unlinkOpenApi(folderId: UUID): Observable<Folder> {
    return this.http.delete<Folder>(`${this.backendUrl}/folder/${folderId}/openapi`, {
      withCredentials: true
    });
  }

  async syncOpenApi(folderId: UUID, specUrl: string): Promise<OpenApiSyncReport> {
    let response: Response;
    try {
      response = await fetch(specUrl, {credentials: 'omit', mode: 'cors'});
    } catch {
      throw new Error(this.translate.instant('service.errors.openApiFetchFailed'));
    }
    if (!response.ok) throw new Error(this.translate.instant('service.errors.openApiHttpFailed', {status: response.status}));

    let document: unknown;
    try {
      document = await response.json();
    } catch {
      throw new Error(this.translate.instant('service.errors.invalidJson'));
    }
    const operations: OpenApiOperation[] = parseOpenApiSpec(document, response.url || specUrl);
    return firstValueFrom(this.http.post<OpenApiSyncReport>(
      `${this.backendUrl}/folder/${folderId}/openapi/sync`,
      {operations},
      {withCredentials: true},
    ));
  }
}
