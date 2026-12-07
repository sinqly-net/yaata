import {inject, Injectable} from '@angular/core';
import {HttpClient} from '@angular/common/http';
import {Observable} from 'rxjs';
import {environment} from 'root/environments/environment';
import {UUID} from 'types/UUID';
import {readCookie} from 'interceptor/auth.interceptor';
import {injectServiceTranslations} from 'services/service-translations';
import {readBackendErrorMessage, translateBackendErrorText} from 'utils/backend-error-translations';

export interface KafkaPublishResult {
  topic: string;
  partition: number;
  offset: number;
}

export type KafkaConsumeFrame =
  | {type: 'start'; topic: string}
  | {type: 'message'; value: string; partition: number; offset: number; timestamp: number | null; truncated: boolean}
  | {type: 'error'; message: string}
  | {type: 'end'};

@Injectable({providedIn: 'root'})
export class KafkaRequestService {
  private readonly http = inject(HttpClient);
  private readonly translate = injectServiceTranslations();
  private readonly backendUrl = environment.backend_url;

  publish(requestId: UUID, environmentId: UUID | null): Observable<KafkaPublishResult> {
    return this.http.post<KafkaPublishResult>(`${this.backendUrl}/kafka/publish`, {
      id: requestId,
      environment_id: environmentId,
    }, {withCredentials: true});
  }

  consume(requestId: UUID, environmentId: UUID | null): Observable<KafkaConsumeFrame> {
    return new Observable(subscriber => {
      const controller = new AbortController();
      let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;

      const run = async () => {
        try {
          const csrfToken = readCookie('csrf_token');
          const response = await fetch(`${this.backendUrl}/kafka/consume`, {
            method: 'POST',
            credentials: 'include',
            headers: {'Content-Type': 'application/json', ...(csrfToken ? {'X-CSRF-Token': csrfToken} : {})},
            body: JSON.stringify({id: requestId, environment_id: environmentId}),
            signal: controller.signal,
          });
          if (!response.ok) {
            if (response.status === 401) window.location.href = `${this.backendUrl}/auth/login`;
            const fallback = this.translate.instant('service.errors.kafkaFailed', {status: response.status});
            throw new Error(await readBackendErrorMessage(response, fallback, this.translate));
          }
          if (!response.body) throw new Error(this.translate.instant('service.errors.kafkaStreamUnreadable'));

          reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let ended = false;
          while (!subscriber.closed && !ended) {
            const {done, value} = await reader.read();
            buffer += decoder.decode(value, {stream: !done});
            if (buffer.length > 8 * 1024 * 1024) throw new Error(this.translate.instant('service.errors.kafkaMessageTooLarge'));
            let newline: number;
            while ((newline = buffer.indexOf('\n')) !== -1) {
              const line = buffer.slice(0, newline);
              buffer = buffer.slice(newline + 1);
              if (!line.trim()) continue;
              const frame = JSON.parse(line) as KafkaConsumeFrame;
              if (frame.type === 'start' && typeof frame.topic === 'string') {
                // Stream is ready.
              } else if (frame.type === 'message'
                && typeof frame.value === 'string'
                && typeof frame.partition === 'number'
                && typeof frame.offset === 'number') {
                // A Kafka record arrived.
              } else if (frame.type === 'error' && typeof frame.message === 'string') {
                ended = true;
              } else if (frame.type === 'end') {
                ended = true;
              } else {
                throw new Error(this.translate.instant('service.errors.kafkaStreamInvalid'));
              }
              subscriber.next(frame.type === 'error'
                ? {...frame, message: translateBackendErrorText(frame.message, this.translate)}
                : frame);
              if (subscriber.closed) return;
            }
            if (done && !ended) throw new Error(this.translate.instant('service.errors.kafkaStreamEnded'));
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
}