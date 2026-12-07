import {inject, Service} from '@angular/core';
import {HttpClient} from '@angular/common/http';
import {Observable} from 'rxjs';
import {environment} from 'root/environments/environment';
import {Request} from 'types/Request';
import {RequestHistory} from 'types/RequestHistory';
import {UUID} from 'types/UUID';
import {EnvironmentSelectionService} from 'services/environment-selection.service';
import {readCookie} from 'interceptor/auth.interceptor';
import {injectServiceTranslations} from 'services/service-translations';
import {readBackendErrorMessage, translateBackendErrorText} from 'utils/backend-error-translations';

export type ExecutionFrame =
  | {type: 'start'; status_code: number; headers: Record<string, string>}
  | {type: 'chunk'; data: string}
  | {type: 'end'}
  | {type: 'result'; result: RequestHistory}
  | {type: 'error'; message: string};

@Service()
export class Requesting {
  private http = inject(HttpClient);
  private environmentSelection = inject(EnvironmentSelectionService);
  private readonly translate = injectServiceTranslations();
  private backendUrl = environment.backend_url;

  execute(request: Request): Observable<RequestHistory> {
    return this.http.post<RequestHistory>(
      `${this.backendUrl}/request/execute`,
      {
        id: request.id,
        environment_id: this.environmentSelection.selectedEnvironmentId(),
        name: request.name,
        url: request.url,
        method: request.method,
        headers: request.headers,
        query_params: request.query_params,
        body: request.body,
      },
      {
        withCredentials: true,
      }
    );
  }

  executeStreaming(request: Request): Observable<ExecutionFrame> {
    return new Observable(subscriber => {
      const controller = new AbortController();
      let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
      const csrfToken = readCookie('csrf_token');

      const run = async () => {
        try {
          const response = await fetch(`${this.backendUrl}/request/execute/stream`, {
            method: 'POST',
            credentials: 'include',
            headers: {'Content-Type': 'application/json', ...(csrfToken ? {'X-CSRF-Token': csrfToken} : {})},
            body: JSON.stringify({
              id: request.id,
              environment_id: this.environmentSelection.selectedEnvironmentId(),
              name: request.name,
              url: request.url,
              method: request.method,
              headers: request.headers,
              query_params: request.query_params,
              body: request.body,
            }),
            signal: controller.signal,
          });
          if (!response.ok) {
            if (response.status === 401) window.location.href = `${this.backendUrl}/auth/login`;
            const fallback = this.translate.instant('service.errors.requestFailed', {status: response.status});
            throw new Error(await readBackendErrorMessage(response, fallback, this.translate));
          }
          if (!response.body) throw new Error(this.translate.instant('service.errors.streamUnreadable'));
          reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let started = false;
          let finished = false;
          while (!subscriber.closed && !finished) {
            const {done, value} = await reader.read();
            buffer += decoder.decode(value, {stream: !done});
            let newline: number;
            while ((newline = buffer.indexOf('\n')) !== -1) {
              const line = buffer.slice(0, newline);
              buffer = buffer.slice(newline + 1);
              if (!line.trim()) continue;
              const frame = JSON.parse(line) as ExecutionFrame;
              if (finished) throw new Error(this.translate.instant('service.errors.streamAfterEnd'));
              if (frame.type === 'start' && !started && typeof frame.status_code === 'number' && frame.headers && typeof frame.headers === 'object') {
                started = true;
              } else if (frame.type === 'chunk' && started && typeof frame.data === 'string') {
                // Continue the active stream.
              } else if ((frame.type === 'end' && started) || (frame.type === 'result' && !started && frame.result) || (frame.type === 'error' && typeof frame.message === 'string')) {
                finished = true;
              } else {
                throw new Error(this.translate.instant('service.errors.streamInvalid'));
              }
              subscriber.next(frame.type === 'error'
                ? {...frame, message: translateBackendErrorText(frame.message, this.translate)}
                : frame);
              if (subscriber.closed) return;
            }
            if (done && !finished) throw new Error(this.translate.instant('service.errors.streamIncomplete'));
          }
          if (!subscriber.closed) subscriber.complete();
        } catch (error) {
          if (!subscriber.closed) subscriber.error(error);
        } finally {
          if (reader) {
            try { await reader.cancel(); } catch { /* Already closed or aborted. */ }
            reader.releaseLock();
          }
        }
      };
      void run();
      return () => {
        controller.abort();
        if (reader) void reader.cancel().catch(() => {});
      };
    });
  }

  getHistory(requestId: UUID): Observable<RequestHistory[]> {
    return this.http.get<RequestHistory[]>(
      `${this.backendUrl}/request/${requestId}/history`,
      {
        withCredentials: true,
      }
    );
  }

  getHistoryDetail(historyId: UUID): Observable<RequestHistory> {
    return this.http.get<RequestHistory>(
      `${this.backendUrl}/request/history/${historyId}`,
      {
        withCredentials: true,
      }
    );
  }
}
