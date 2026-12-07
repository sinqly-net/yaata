import {Injectable, signal} from '@angular/core';
import {environment} from 'root/environments/environment';
import {UUID} from 'types/UUID';
import {injectServiceTranslations} from 'services/service-translations';
import {translateBackendErrorText} from 'utils/backend-error-translations';

export type WebSocketConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';
export interface WebSocketLogEntry {
  direction: 'sent' | 'received' | 'error';
  message: string;
  time: string;
}

const MAX_LOG_ENTRIES = 200;
const MAX_MESSAGE_BYTES = 1024 * 1024;
const MAX_LOG_BYTES = 2 * 1024 * 1024;

@Injectable()
export class WebSocketRequestClientService {
  private readonly translate = injectServiceTranslations();
  readonly status = signal<WebSocketConnectionStatus>('disconnected');
  readonly messages = signal<WebSocketLogEntry[]>([]);
  readonly errorMessage = signal<string | null>(null);
  private socket: WebSocket | null = null;

  connect(requestId: UUID, environmentId: UUID | null): void {
    this.disconnect();
    this.messages.set([]);
    this.errorMessage.set(null);
    this.status.set('connecting');

    try {
      const socket = new WebSocket(this.buildSocketUrl(requestId, environmentId));
      this.socket = socket;
      socket.onopen = () => {
        if (this.socket !== socket) return;
        this.status.set('connected');
      };
      socket.onmessage = event => {
        if (this.socket !== socket) return;
        this.handleEvent(event.data);
      };
      socket.onerror = () => {
        if (this.socket !== socket) return;
        this.setError(this.translate.instant('service.errors.backendConnectionFailed'));
      };
      socket.onclose = event => {
        if (this.socket !== socket) return;
        this.socket = null;
        if (event.code !== 1000 && this.status() !== 'error') {
          this.setError(this.translate.instant('service.errors.socketClosedUnexpectedly'));
        }
        this.status.set('disconnected');
      };
    } catch {
      this.setError(this.translate.instant('service.errors.socketStartFailed'));
    }
  }

  send(message: string): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return false;
    if (new TextEncoder().encode(message).byteLength > MAX_MESSAGE_BYTES) {
      this.setError(this.translate.instant('service.errors.messageTooLarge'));
      return false;
    }
    try {
      this.socket.send(JSON.stringify({type: 'send', message}));
      this.appendMessage('sent', message);
      return true;
    } catch {
      this.setError(this.translate.instant('service.errors.messageSendFailed'));
      return false;
    }
  }

  disconnect(): void {
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      if (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN) {
        socket.close(1000, 'Client disconnected');
      }
    }
    this.status.set('disconnected');
  }

  private handleEvent(raw: unknown): void {
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(String(raw)) as Record<string, unknown>;
    } catch {
      this.setError(this.translate.instant('service.errors.socketResponseInvalid'));
      return;
    }

    if (event['type'] === 'connected') {
      this.status.set('connected');
    } else if (event['type'] === 'message' && typeof event['message'] === 'string') {
      this.appendMessage('received', event['message']);
    } else if (event['type'] === 'closed') {
      const code = event['code'];
      const reason = typeof event['reason'] === 'string' ? event['reason'] : '';
      if (code && code !== 1000) this.setError(reason || this.translate.instant('service.errors.targetConnectionClosed', {code}));
      this.status.set('disconnected');
    } else if (event['type'] === 'error') {
      this.setError(typeof event['message'] === 'string'
        ? translateBackendErrorText(event['message'], this.translate)
        : this.translate.instant('service.errors.socketError'));
    }
  }

  private setError(message: string): void {
    this.errorMessage.set(message);
    this.status.set('error');
    this.appendMessage('error', message);
  }

  private appendMessage(direction: WebSocketLogEntry['direction'], message: string): void {
    this.messages.update(entries => {
      const next = [...entries, {direction, message, time: new Date().toLocaleTimeString()}];
      let totalBytes = next.reduce((total, entry) => total + new TextEncoder().encode(entry.message).byteLength, 0);
      while (next.length > MAX_LOG_ENTRIES || (totalBytes > MAX_LOG_BYTES && next.length > 1)) {
        const removed = next.shift();
        if (removed) totalBytes -= new TextEncoder().encode(removed.message).byteLength;
      }
      return next;
    });
  }

  private buildSocketUrl(requestId: UUID, environmentId: UUID | null): string {
    const url = new URL(environment.backend_url, window.location.origin);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.pathname = `${url.pathname.replace(/\/$/, '')}/request/${requestId}/websocket`;
    if (environmentId) url.searchParams.set('environment_id', environmentId);
    return url.toString();
  }
}