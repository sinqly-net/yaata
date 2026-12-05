import {AfterViewInit, Component, computed, ElementRef, inject, input, OnDestroy, signal, viewChild} from '@angular/core';
import {Request} from 'types/Request';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {CurrentRequestStore} from 'stores/current-request.store';
import {TreeContextMenuService} from 'services/tree-context-menu.service';
import {getMethodBadgeClass, getMethodShort} from 'utils/method-colors';
import {I18nPipe} from 'pipes/i18n.pipe';
import {draggable, dropTargetForElements} from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import {UUID} from 'types/UUID';
import {getTreeDropPosition} from 'utils/tree-order';
import {RequestMoveService} from 'services/request-move.service';
import {WorkspaceCollaborationService} from 'services/workspace-collaboration.service';

@Component({
  selector: 'app-request-item',
  imports: [I18nPipe],
  templateUrl: './request-item.html',
  styleUrl: './request-item.scss',
})
export class RequestItem implements AfterViewInit, OnDestroy {
  request = input.required<Request>();
  folderId = input.required<UUID>();
  margin_index = input<number>(0);
  siblingIndex = input<number>(0);
  private readonly requestElement = viewChild.required<ElementRef<HTMLButtonElement>>('requestElement');

  protected globalSelectionStore = inject(GlobalSelectionStore);
  protected currentRequestStore = inject(CurrentRequestStore);
  protected readonly collaboration = inject(WorkspaceCollaborationService);
  private readonly contextMenuService = inject(TreeContextMenuService);
  private readonly requestMoveService = inject(RequestMoveService);

  isSelected = computed(() => this.currentRequestStore.id() === this.request().id);
  isDragging = signal<boolean>(false);
  dropPosition = signal<'before' | 'after' | null>(null);
  private cleanupDraggable?: () => void;
  private cleanupDropTarget?: () => void;

  ngAfterViewInit(): void {
    this.cleanupDraggable = draggable({
      element: this.requestElement().nativeElement,
      getInitialData: () => ({
        type: 'yaata/tree-item',
        itemType: 'request',
        itemId: this.request().id,
        sourceParentId: this.folderId(),
        collectionId: this.globalSelectionStore.selectedCollection?.()?.id,
      }),
      onDragStart: () => this.isDragging.set(true),
      onDrop: () => this.isDragging.set(false),
    });
    this.cleanupDropTarget = dropTargetForElements({
      element: this.requestElement().nativeElement,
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
      && data['itemId'] !== this.request().id
      && !!collectionId
      && data['collectionId'] === collectionId
      && !this.requestMoveService.isMoving();
  }

  private updateDropPosition(clientY: number): void {
    const rect = this.requestElement().nativeElement.getBoundingClientRect();
    this.dropPosition.set(getTreeDropPosition(clientY, rect.top, rect.height, false) as 'before' | 'after');
  }

  private handleDrop(data: Record<string, unknown>, clientY: number): void {
    if (!this.canAcceptDrop(data)) return;
    const collectionId = this.globalSelectionStore.selectedCollection?.()?.id;
    if (!collectionId) return;

    const rect = this.requestElement().nativeElement.getBoundingClientRect();
    const position = getTreeDropPosition(clientY, rect.top, rect.height, false) as 'before' | 'after';
    void this.requestMoveService.moveTreeItem(
      data['itemType'] as 'folder' | 'request',
      data['itemId'] as UUID,
      this.folderId(),
      this.siblingIndex() + (position === 'after' ? 1 : 0),
      collectionId,
    );
  }

  selectRequest() {
    this.currentRequestStore.setRequest(this.request());
  }

  onContextMenu(event: MouseEvent) {
    this.contextMenuService.openRequestMenu(event, this.request());
  }

  getMethodBadgeClass(method: string): string {
    return getMethodBadgeClass(method);
  }

  getMethodShort(method: string): string {
    return getMethodShort(method);
  }

}
