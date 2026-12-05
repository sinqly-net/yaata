import {TestBed} from '@angular/core/testing';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {WorkspaceCollaborationService} from 'services/workspace-collaboration.service';
import {UUID} from 'types/UUID';
import {CurrentRequestStore} from 'stores/current-request.store';

class FakeWebSocket {
  static OPEN = 1;
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: {data: string}) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(readonly url: string) {}

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  receive(message: Record<string, unknown>): void {
    this.onmessage?.({data: JSON.stringify(message)});
  }

  send(message: string): void {
    this.sent.push(message);
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }
}

describe('WorkspaceCollaborationService', () => {
  let service: WorkspaceCollaborationService;
  let sockets: FakeWebSocket[];
  let selectedRequestId: string;
  let markStale: ReturnType<typeof vi.fn>;
  const reloadWorkspaces = vi.fn();

  beforeEach(() => {
    sockets = [];
    selectedRequestId = '';
    markStale = vi.fn();
    reloadWorkspaces.mockReset();
    vi.stubGlobal('WebSocket', class extends FakeWebSocket {
      constructor(url: string) {
        super(url);
        sockets.push(this);
      }
    } as unknown as typeof WebSocket);
    TestBed.configureTestingModule({
      providers: [
        WorkspaceCollaborationService,
        {provide: CurrentRequestStore, useValue: {id: () => selectedRequestId, markStale}},
        {provide: GlobalSelectionStore, useValue: {reloadWorkspaces}},
      ],
    });
    service = TestBed.inject(WorkspaceCollaborationService);
  });

  afterEach(() => {
    service.disconnect();
    vi.unstubAllGlobals();
  });

  it('connects to the selected workspace and acquires an edit lock', () => {
    service.connect('workspace-1' as UUID);
    const socket = sockets[0];
    expect(socket.url).toContain('/api/workspace/workspace-1/collaboration');
    socket.open();
    socket.receive({type: 'state', revision: 1, locks: []});

    service.acquireLock('request', 'request-1' as UUID);
    expect(JSON.parse(socket.sent[0])).toEqual({type: 'lock', resourceType: 'request', resourceId: 'request-1'});
    expect(service.canEdit('request', 'request-1' as UUID)).toBe(false);

    socket.receive({type: 'lock-granted', resourceType: 'request', resourceId: 'request-1'});
    socket.receive({
      type: 'state', revision: 1,
      locks: [{resourceType: 'request', resourceId: 'request-1', userId: 'me', userName: 'Me', mine: true, expiresAt: ''}],
    });
    expect(service.canEdit('request', 'request-1' as UUID)).toBe(true);
  });

  it('prevents editing a resource held by another user and reloads changed workspace data', () => {
    service.connect('workspace-1' as UUID);
    const socket = sockets[0];
    socket.open();
    socket.receive({
      type: 'state', revision: 2,
      locks: [{resourceType: 'folder', resourceId: 'folder-1', userId: 'other', userName: 'Alex', mine: false, expiresAt: ''}],
    });
    expect(service.canEdit('folder', 'folder-1' as UUID)).toBe(false);

    socket.receive({type: 'workspace-changed', revision: 3});
    expect(reloadWorkspaces).toHaveBeenCalledTimes(2);
  });

  it('keeps a lock until all local editor references release it', () => {
    service.connect('workspace-1' as UUID);
    const socket = sockets[0];
    socket.open();
    socket.receive({type: 'state', revision: 0, locks: []});

    service.acquireLock('folder', 'folder-1' as UUID);
    service.acquireLock('folder', 'folder-1' as UUID);
    service.releaseLock('folder', 'folder-1' as UUID);
    expect(socket.sent.map(message => JSON.parse(message).type)).toEqual(['lock']);
    service.releaseLock('folder', 'folder-1' as UUID);
    expect(socket.sent.map(message => JSON.parse(message).type)).toEqual(['lock', 'unlock']);
  });

  it('re-acquires a request after another editor releases it and marks its draft stale', () => {
    selectedRequestId = 'request-1';
    service.connect('workspace-1' as UUID);
    const socket = sockets[0];
    socket.open();
    socket.receive({
      type: 'state', revision: 1,
      locks: [{resourceType: 'request', resourceId: 'request-1', userId: 'other', userName: 'Alex', mine: false, expiresAt: ''}],
    });
    service.acquireLock('request', 'request-1' as UUID);
    socket.receive({type: 'lock-denied', resourceType: 'request', resourceId: 'request-1'});

    socket.receive({type: 'state', revision: 2, locks: []});

    expect(JSON.parse(socket.sent.at(-1)!)).toEqual({type: 'lock', resourceType: 'request', resourceId: 'request-1'});
    socket.receive({type: 'lock-granted', resourceType: 'request', resourceId: 'request-1'});
    socket.receive({
      type: 'state', revision: 2,
      locks: [{resourceType: 'request', resourceId: 'request-1', userId: 'me', userName: 'Me', mine: true, expiresAt: ''}],
    });
    socket.receive({type: 'workspace-changed', revision: 3});

    expect(markStale).toHaveBeenCalled();
    expect(service.canEdit('request', 'request-1' as UUID)).toBe(true);
  });
});