import {AfterViewInit, Component, ElementRef, inject, input, OnDestroy, signal, viewChild} from '@angular/core';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {Folder} from 'types/Folder';
import {RequestItem} from 'components/collection/folder-tree/request-item/request-item';
import {TreeContextMenuService} from 'services/tree-context-menu.service';
import {dropTargetForElements} from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import {RequestMoveService} from 'services/request-move.service';

@Component({
  selector: 'app-folder-tree',
  imports: [
    RequestItem
  ],
  templateUrl: './folder-tree.html',
  styleUrl: './folder-tree.scss',
})
export class FolderTree implements AfterViewInit, OnDestroy {
  globalSelectionStore = inject(GlobalSelectionStore);
  private readonly contextMenuService = inject(TreeContextMenuService);
  private readonly requestMoveService = inject(RequestMoveService);

  folder = input.required<Folder>();
  margin_index = input.required<number>();
  private readonly folderDropTarget = viewChild.required<ElementRef<HTMLElement>>('folderDropTarget');

  isOpen = signal<boolean>(true);
  isDragTarget = signal<boolean>(false);
  private cleanupDropTarget?: () => void;

  ngAfterViewInit(): void {
    this.cleanupDropTarget = dropTargetForElements({
      element: this.folderDropTarget().nativeElement,
      canDrop: ({source}) => {
        const data = source.data;
        const collectionId = this.globalSelectionStore.selectedCollection?.()?.id;
        return data['type'] === 'yaata/request'
          && typeof data['requestId'] === 'string'
          && typeof data['sourceFolderId'] === 'string'
          && data['sourceFolderId'] !== this.folder().id
          && !!collectionId
          && data['collectionId'] === collectionId
          && !this.requestMoveService.isMoving();
      },
      onDragEnter: () => this.isDragTarget.set(true),
      onDragLeave: () => this.isDragTarget.set(false),
      onDrop: ({source}) => {
        this.isDragTarget.set(false);
        const data = source.data;
        const collectionId = this.globalSelectionStore.selectedCollection?.()?.id;
        if (typeof data['requestId'] !== 'string'
          || typeof data['sourceFolderId'] !== 'string'
          || !collectionId) return;
        void this.requestMoveService.moveRequest(data['requestId'], data['sourceFolderId'], this.folder().id, collectionId);
      },
    });
  }

  ngOnDestroy(): void {
    this.cleanupDropTarget?.();
  }

  toggle() {
    this.isOpen.update((open) => !open);
  }

  onContextMenu(event: MouseEvent) {
    this.contextMenuService.openFolderMenu(event, this.folder());
  }
}
