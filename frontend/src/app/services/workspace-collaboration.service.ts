import {Injectable, inject, signal} from '@angular/core';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {environment} from 'root/environments/environment';
import {UUID} from 'types/UUID';
import {CurrentRequestStore} from 'stores/current-request.store';

export type CollaborationResourceType = 'request' | 'folder' | 'collection';
export type CollaborationStatus = 'disconnected' | 'connecting' | 'connected';

export interface CollaborationLock {
  resourceType: CollaborationResourceType;
  resourceId: UUID;
  userId: UUID;
  userName: string;
  mine: boolean;
  expiresAt: string;
}

interface CollaborationStateEvent {
  type: 'state';
  revision: number;
  locks: CollaborationLock[];
}

const HEARTBEAT_INTERVAL = 15_000;
const INITIAL_RECONNECT_DELAY = 1_000;
const MAX_RECONNECT_DELAY = 10_000;

@Injectable({providedIn: 'root'})
export class WorkspaceCollaborationService {
  readonly status = signal<CollaborationStatus>('disconnected');
  readonly locks = signal<CollaborationLock[]>([]);
  readonly revision = signal(0);
  private readonly pendingLockVersion = signal(0);

  private readonly selectionStore = inject(GlobalSelectionStore);
  private readonly currentRequestStore = inject(CurrentRequestStore);
  private socket: WebSocket | null = null;
  private activeWorkspaceId: UUID | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectDelay = INITIAL_RECONNECT_DELAY;
  private manuallyDisconnected = false;
  private hasWorkspaceSnapshot = false;
  private readonly desiredLocks = new Map<string, {resourceType: CollaborationResourceType; resourceId: UUID; references: number}>();
  private readonly pendingLocks = new Set<string>();
  private readonly previouslyRemoteLocks = new Set<string>();

  connect(workspaceId: UUID): void {
    if (this.activeWorkspaceId === workspaceId) return;
    this.disconnect();
    this.manuallyDisconnected = false;
    this.activeWorkspaceId = workspaceId;
    this.reconnectDelay = INITIAL_RECONNECT_DELAY;
    this.hasWorkspaceSnapshot = false;
    this.openSocket();
  }

  disconnect(): void {
    this.manuallyDisconnected = true;
    this.activeWorkspaceId = null;
    this.hasWorkspaceSnapshot = false;
    this.desiredLocks.clear();
    this.pendingLocks.clear();
    this.previouslyRemoteLocks.clear();
    this.locks.set([]);
    this.status.set('disconnected');
    this.clearTimers();
    const socket = this.socket;
    this.socket = null;
    socket?.close();
  }

  acquireLock(resourceType: CollaborationResourceType, resourceId: UUID): void {
    if (!this.activeWorkspaceId || !resourceId) return;
    const key = this.resourceKey(resourceType, resourceId);
    const existing = this.desiredLocks.get(key);
    if (existing) {
      existing.references += 1;
      return;
    }
    this.desiredLocks.set(key, {resourceType, resourceId, references: 1});
    this.pendingLocks.add(key);
    this.pendingLockVersion.update(version => version + 1);
    this.send({type: 'lock', resourceType, resourceId});
  }

  releaseLock(resourceType: CollaborationResourceType, resourceId: UUID | null | undefined): void {
    if (!resourceId) return;
    const key = this.resourceKey(resourceType, resourceId);
    const existing = this.desiredLocks.get(key);
    if (existing && existing.references > 1) {
      existing.references -= 1;
      return;
    }
    this.desiredLocks.delete(key);
    this.pendingLocks.delete(key);
    this.pendingLockVersion.update(version => version + 1);
    this.send({type: 'unlock', resourceType, resourceId});
    this.locks.update(locks => locks.filter(lock => this.resourceKey(lock.resourceType, lock.resourceId) !== key));
  }

  lockOwner(resourceType: CollaborationResourceType, resourceId: UUID | null | undefined): CollaborationLock | undefined {
    if (!resourceId) return undefined;
    return this.locks().find(lock => lock.resourceType === resourceType && lock.resourceId === resourceId);
  }

  canEdit(resourceType: CollaborationResourceType, resourceId: UUID | null | undefined): boolean {
    this.pendingLockVersion();
    if (this.status() !== 'connected') return false;
    if (!resourceId) return true;
    const key = this.resourceKey(resourceType, resourceId);
    if (this.pendingLocks.has(key)) return false;
    const owner = this.lockOwner(resourceType, resourceId);
    return !owner || owner.mine;
  }

  acknowledgeFresh(resourceType: CollaborationResourceType, resourceId: UUID): void {
    this.previouslyRemoteLocks.delete(this.resourceKey(resourceType, resourceId));
  }

  private openSocket(): void {
    const workspaceId = this.activeWorkspaceId;
    if (!workspaceId || this.manuallyDisconnected) return;
    this.status.set('connecting');
    const endpoint = new URL(`${environment.backend_url.replace(/\/$/, '')}/workspace/${workspaceId}/collaboration`, window.location.href);
    endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(endpoint.toString());
    this.socket = socket;

    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.status.set('connecting');
      this.reconnectDelay = INITIAL_RECONNECT_DELAY;
      for (const lock of this.desiredLocks.values()) {
        this.pendingLocks.add(this.resourceKey(lock.resourceType, lock.resourceId));
        this.send({type: 'lock', ...lock});
      }
      this.heartbeatTimer = setInterval(() => this.send({type: 'ping'}), HEARTBEAT_INTERVAL);
    };

    socket.onmessage = event => this.handleMessage(event.data);
    socket.onerror = () => socket.close();
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.locks.set([]);
      this.pendingLocks.clear();
      this.status.set('disconnected');
      this.clearHeartbeat();
      if (!this.manuallyDisconnected && this.activeWorkspaceId) {
        this.reconnectTimer = setTimeout(() => this.openSocket(), this.reconnectDelay);
        this.reconnectDelay = Math.min(this.reconnectDelay * 2, MAX_RECONNECT_DELAY);
      }
    };
  }

  private handleMessage(raw: unknown): void {
    if (typeof raw !== 'string') return;
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    if (message['type'] === 'state' && Array.isArray(message['locks'])) {
      const state = message as unknown as CollaborationStateEvent;
      const firstWorkspaceSnapshot = !this.hasWorkspaceSnapshot;
      const workspaceChanged = this.hasWorkspaceSnapshot && state.revision > this.revision();
      const activeLockKeys = new Set<string>();
      for (const lock of state.locks) {
        const key = this.resourceKey(lock.resourceType, lock.resourceId);
        activeLockKeys.add(key);
        if (!lock.mine) this.previouslyRemoteLocks.add(key);
      }
      this.locks.set(state.locks);
      this.revision.set(state.revision);
      this.status.set('connected');
      this.hasWorkspaceSnapshot = true;
      if (firstWorkspaceSnapshot || workspaceChanged) this.selectionStore.reloadWorkspaces();
      const currentRequestId = this.currentRequestStore.id();
      if (currentRequestId && state.locks.some(lock => lock.resourceType === 'request' && lock.resourceId === currentRequestId && !lock.mine)) {
        this.currentRequestStore.markStale();
      }
      if (workspaceChanged && currentRequestId && this.previouslyRemoteLocks.has(this.resourceKey('request', currentRequestId))) {
        this.currentRequestStore.markStale();
      }
      for (const desired of this.desiredLocks.values()) {
        const key = this.resourceKey(desired.resourceType, desired.resourceId);
        if (!activeLockKeys.has(key) && !this.pendingLocks.has(key)) {
          this.pendingLocks.add(key);
          this.pendingLockVersion.update(version => version + 1);
          this.send({type: 'lock', resourceType: desired.resourceType, resourceId: desired.resourceId});
        }
      }
      for (const lock of state.locks) {
        if (this.pendingLocks.delete(this.resourceKey(lock.resourceType, lock.resourceId))) {
          this.pendingLockVersion.update(version => version + 1);
        }
      }
    } else if (message['type'] === 'lock-granted' || message['type'] === 'lock-denied') {
      const resourceType = message['resourceType'] as CollaborationResourceType;
      const resourceId = message['resourceId'];
      if (typeof resourceId === 'string' && this.pendingLocks.delete(this.resourceKey(resourceType, resourceId))) {
        this.pendingLockVersion.update(version => version + 1);
      }
    } else if (message['type'] === 'error' && typeof message['resourceType'] === 'string' && typeof message['resourceId'] === 'string') {
      if (this.pendingLocks.delete(this.resourceKey(message['resourceType'] as CollaborationResourceType, message['resourceId']))) {
        this.pendingLockVersion.update(version => version + 1);
      }
    } else if (message['type'] === 'workspace-changed' && typeof message['revision'] === 'number') {
      if (message['revision'] > this.revision()) {
        this.revision.set(message['revision']);
        const currentRequestId = this.currentRequestStore.id();
        if (currentRequestId && this.previouslyRemoteLocks.has(this.resourceKey('request', currentRequestId))) {
          this.currentRequestStore.markStale();
        }
        this.selectionStore.reloadWorkspaces();
      }
    }
  }

  private send(message: Record<string, unknown>): void {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(message));
    }
  }

  private resourceKey(resourceType: CollaborationResourceType, resourceId: UUID): string {
    return `${resourceType}:${resourceId}`;
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  private clearTimers(): void {
    this.clearHeartbeat();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }
}