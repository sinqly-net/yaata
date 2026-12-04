import {Folder} from 'types/Folder';
import {Request} from 'types/Request';
import {getTreeDropPosition, orderFolders, orderTreeItems} from './tree-order';

describe('tree order', () => {
  const createdAt = new Date('2026-01-01T00:00:00Z');

  const folder = (id: string, sort_order: number | null): Folder => ({
    id,
    name: id,
    sort_order,
    folders: [],
    requests: [],
    created_at: createdAt,
  });

  const request = (id: string, sort_order: number | null): Request => ({
    id,
    name: id,
    sort_order,
    folder_id: 'parent',
    url: '',
    body: null,
    query_params: [],
    headers: [],
    method: 'GET',
    created_at: createdAt,
  });

  it('orders folder and request siblings by sort order with a deterministic legacy fallback', () => {
    const folders = [folder('legacy-folder', null), folder('folder-last', 2), folder('folder-first', 0)];
    const requests = [request('legacy-request', null), request('request-middle', 1)];
    const result = orderTreeItems({folders, requests});

    expect(result.map((item) => item.id)).toEqual([
      'folder-first',
      'request-middle',
      'folder-last',
      'legacy-folder',
      'legacy-request',
    ]);
  });

  it('orders collection-root folders using their persisted positions', () => {
    expect(orderFolders([folder('second', 1), folder('first', 0)]).map((item) => item.id)).toEqual(['first', 'second']);
  });

  it('distinguishes before/after drop zones and folder drop-ins', () => {
    expect(getTreeDropPosition(102, 100, 40, false)).toBe('before');
    expect(getTreeDropPosition(138, 100, 40, false)).toBe('after');
    expect(getTreeDropPosition(105, 100, 40, true)).toBe('before');
    expect(getTreeDropPosition(120, 100, 40, true)).toBe('inside');
    expect(getTreeDropPosition(135, 100, 40, true)).toBe('after');
  });
});