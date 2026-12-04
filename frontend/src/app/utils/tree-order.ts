import {Folder} from 'types/Folder';
import {Request} from 'types/Request';

export type OrderedTreeItem =
  | {type: 'folder'; id: string; sort_order?: number | null; created_at: Date; folder: Folder}
  | {type: 'request'; id: string; sort_order?: number | null; created_at: Date; request: Request};

type SortableItem = {id: string; sort_order?: number | null; created_at: Date};

export function orderTreeItems(folder: Pick<Folder, 'folders' | 'requests'>): OrderedTreeItem[] {
  const items: OrderedTreeItem[] = [
    ...folder.folders.map((child) => ({
      type: 'folder' as const,
      id: child.id,
      sort_order: child.sort_order,
      created_at: child.created_at,
      folder: child,
    })),
    ...folder.requests.map((request) => ({
      type: 'request' as const,
      id: request.id,
      sort_order: request.sort_order,
      created_at: request.created_at,
      request,
    })),
  ];

  return items.sort(compareTreeItems);
}

export function orderFolders(folders: Folder[]): Folder[] {
  return [...folders].sort((left, right) => compareSortableItems(left, right, 0, 0));
}

export function getTreeDropPosition(
  clientY: number,
  top: number,
  height: number,
  folderTarget: boolean,
): 'before' | 'after' | 'inside' {
  const offset = clientY - top;
  if (folderTarget) {
    if (offset < height * 0.25) return 'before';
    if (offset > height * 0.75) return 'after';
    return 'inside';
  }
  return offset < height * 0.5 ? 'before' : 'after';
}

function compareTreeItems(left: OrderedTreeItem, right: OrderedTreeItem): number {
  return compareSortableItems(left, right, left.type === 'folder' ? 0 : 1, right.type === 'folder' ? 0 : 1);
}

function compareSortableItems(
  left: SortableItem,
  right: SortableItem,
  leftTypeOrder: number,
  rightTypeOrder: number,
): number {
  const leftHasOrder = left.sort_order != null;
  const rightHasOrder = right.sort_order != null;
  if (leftHasOrder !== rightHasOrder) return leftHasOrder ? -1 : 1;
  if (leftHasOrder && rightHasOrder && left.sort_order !== right.sort_order) {
    return left.sort_order! - right.sort_order!;
  }
  if (leftTypeOrder !== rightTypeOrder) return leftTypeOrder - rightTypeOrder;

  const leftCreatedAt = new Date(left.created_at).getTime();
  const rightCreatedAt = new Date(right.created_at).getTime();
  return leftCreatedAt - rightCreatedAt || left.id.localeCompare(right.id);
}