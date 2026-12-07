import {inject, Injectable} from '@angular/core';
import {HttpClient} from '@angular/common/http';
import {Observable} from 'rxjs';
import {environment} from 'root/environments/environment';
import {UUID} from 'types/UUID';
import {readCookie} from 'interceptor/auth.interceptor';
import {injectServiceTranslations} from 'services/service-translations';
import {readBackendErrorMessage, translateBackendErrorText} from 'utils/backend-error-translations';

export interface MqttPublishResult {
  topic: string;
  qos: 0;
}

export type MqttSubscribeFrame =
  | {type: 'start'; topic: string}
  | {type: 'message'; topic: string; payload: string; qos: number; retain: boolean; truncated: boolean}
  | {type: 'error'; message: string}
  | {type: 'end'};

@Injectable({providedIn: 'root'})
export class MqttRequestService {
  private readonly http = inject(HttpClient);
  private readonly translate = injectServiceTranslations();
  private readonly backendUrl = environment.backend_url;

  publish(requestId: UUID, environmentId: UUID | null): Observable<MqttPublishResult> {
    return this.http.post<MqttPublishResult>(`${this.backendUrl}/mqtt/publish`, {
      id: requestId,
      environment_id: environmentId,
    }, {withCredentials: true});
  }

  subscribe(requestId: UUID, environmentId: UUID | null): Observable<MqttSubscribeFrame> {
    return new Observable(subscriber => {
      const controller = new AbortController();
      let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;

      const run = async () => {
        try {
          const csrfToken = readCookie('csrf_token');
          const response = await fetch(`${this.backendUrl}/mqtt/subscribe`, {
            method: 'POST',
            credentials: 'include',
            headers: {'Content-Type': 'application/json', ...(csrfToken ? {'X-CSRF-Token': csrfToken} : {})},
            body: JSON.stringify({id: requestId, environment_id: environmentId}),
            signal: controller.signal,
          });
          if (!response.ok) {
            if (response.status === 401) window.location.href = `${this.backendUrl}/auth/login`;
            const fallback = this.translate.instant('service.errors.mqttFailed', {status: response.status});
            throw new Error(await readBackendErrorMessage(response, fallback, this.translate));
          }
          if (!response.body) throw new Error(this.translate.instant('service.errors.mqttStreamUnreadable'));

          reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let ended = false;
          while (!subscriber.closed && !ended) {
            const {done, value} = await reader.read();
            buffer += decoder.decode(value, {stream: !done});
            let newline: number;
            while ((newline = buffer.indexOf('\n')) !== -1) {
              const line = buffer.slice(0, newline);
              buffer = buffer.slice(newline + 1);
              if (!line.trim()) continue;
              const frame = JSON.parse(line) as MqttSubscribeFrame;
              if (frame.type === 'start' && typeof frame.topic === 'string') {
                // Subscription is ready.
              } else if (frame.type === 'message'
                && typeof frame.topic === 'string'
                && typeof frame.payload === 'string'
                && typeof frame.qos === 'number'
                && typeof frame.retain === 'boolean'
                && typeof frame.truncated === 'boolean') {
                // An MQTT message arrived.
              } else if (frame.type === 'error' && typeof frame.message === 'string') {
                ended = true;
              } else if (frame.type === 'end') {
                ended = true;
              } else {
                throw new Error(this.translate.instant('service.errors.mqttStreamInvalid'));
              }
              subscriber.next(frame.type === 'error'
                ? {...frame, message: translateBackendErrorText(frame.message, this.translate)}
                : frame);
              if (subscriber.closed) return;
            }
            if (buffer.length > 2 * 1024 * 1024) throw new Error(this.translate.instant('service.errors.mqttMessageTooLarge'));
            if (done && !ended) throw new Error(this.translate.instant('service.errors.mqttStreamEnded'));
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