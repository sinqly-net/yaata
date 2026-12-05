import {AfterViewInit, Component, computed, ElementRef, inject, input, OnDestroy, signal, viewChild} from '@angular/core';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {Folder} from 'types/Folder';
import {RequestItem} from 'components/collection/folder-tree/request-item/request-item';
import {TreeContextMenuService} from 'services/tree-context-menu.service';
import {draggable, dropTargetForElements} from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import {RequestMoveService} from 'services/request-move.service';
import {getTreeDropPosition, orderTreeItems} from 'utils/tree-order';
import {UUID} from 'types/UUID';
import {I18nPipe} from 'pipes/i18n.pipe';
import {WorkspaceCollaborationService} from 'services/workspace-collaboration.service';

@Component({
  selector: 'app-folder-tree',
  imports: [
    RequestItem,
    I18nPipe
  ],
  templateUrl: './folder-tree.html',
  styleUrl: './folder-tree.scss',
})
export class FolderTree implements AfterViewInit, OnDestroy {
  globalSelectionStore = inject(GlobalSelectionStore);
  protected readonly collaboration = inject(WorkspaceCollaborationService);
  private readonly contextMenuService = inject(TreeContextMenuService);
  private readonly requestMoveService = inject(RequestMoveService);

  folder = input.required<Folder>();
  margin_index = input.required<number>();
  parentFolderId = input<UUID | null>(null);
  siblingIndex = input<number>(0);
  private readonly folderDropTarget = viewChild.required<ElementRef<HTMLElement>>('folderDropTarget');

  isOpen = signal<boolean>(true);
  isDragging = signal<boolean>(false);
  dropPosition = signal<'before' | 'after' | 'inside' | null>(null);
  orderedChildren = computed(() => orderTreeItems(this.folder()));
  private cleanupDraggable?: () => void;
  private cleanupDropTarget?: () => void;

  ngAfterViewInit(): void {
    const element = this.folderDropTarget().nativeElement;
    this.cleanupDraggable = draggable({
      element,
      getInitialData: () => ({
        type: 'yaata/tree-item',
        itemType: 'folder',
        itemId: this.folder().id,
        sourceParentId: this.parentFolderId(),
        collectionId: this.globalSelectionStore.selectedCollection?.()?.id,
      }),
      onDragStart: () => this.isDragging.set(true),
      onDrop: () => this.isDragging.set(false),
    });
    this.cleanupDropTarget = dropTargetForElements({
      element,
      canDrop: ({source}) => this.canAcceptDrop(source.data),
      onDragEnter: ({location}) => this.updateDropPosition(location.current.input.clientY),
      onDrag: ({location}) => this.updateDropPosition(location.current.input.clientY),
      onDragLeave: () => this.dropPosition.set(null),
      onDrop: ({source, location}) => {
        const clientY = location.current.input.clientY;
        this.dropPosition.set(null);
        this.handleDrop(source.data, clientY);
      },
    });
  }

  ngOnDestroy(): void {
    this.cleanupDraggable?.();
    this.cleanupDropTarget?.();
  }

  private canAcceptDrop(data: Record<string, unknown>): boolean {
    const collectionId = this.globalSelectionStore.selectedCollection?.()?.id;
    return data['type'] === 'yaata/tree-item'
      && (data['itemType'] === 'folder' || data['itemType'] === 'request')
      && typeof data['itemId'] === 'string'
      && data['itemId'] !== this.folder().id
      && !!collectionId
      && data['collectionId'] === collectionId
      && !this.requestMoveService.isMoving();
  }

  private updateDropPosition(clientY: number): void {
    const rect = this.folderDropTarget().nativeElement.getBoundingClientRect();
    this.dropPosition.set(getTreeDropPosition(clientY, rect.top, rect.height, true));
  }

  private handleDrop(data: Record<string, unknown>, clientY: number): void {
    if (!this.canAcceptDrop(data)) return;
    const collectionId = this.globalSelectionStore.selectedCollection?.()?.id;
    if (!collectionId) return;

    const rect = this.folderDropTarget().nativeElement.getBoundingClientRect();
    const position = getTreeDropPosition(clientY, rect.top, rect.height, true);
    const targetParentId = position === 'inside' ? this.folder().id : this.parentFolderId();
    const targetIndex = position === 'inside'
      ? this.orderedChildren().length
      : this.siblingIndex() + (position === 'after' ? 1 : 0);

    void this.requestMoveService.moveTreeItem(
      data['itemType'] as 'folder' | 'request',
      data['itemId'] as UUID,
      targetParentId,
      targetIndex,
      collectionId,
    );
  }

  toggle() {
    this.isOpen.update((open) => !open);
  }

  onContextMenu(event: MouseEvent) {
    this.contextMenuService.openFolderMenu(event, this.folder());
  }
}
