import {AfterViewInit, Component, computed, ElementRef, inject, input, OnDestroy, signal, viewChild} from '@angular/core';
import {Request} from 'types/Request';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {CurrentRequestStore} from 'stores/current-request.store';
import {TreeContextMenuService} from 'services/tree-context-menu.service';
import {getMethodBadgeClass, getMethodShort} from 'utils/method-colors';
import {draggable} from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import {UUID} from 'types/UUID';

@Component({
  selector: 'app-request-item',
  imports: [],
  templateUrl: './request-item.html',
  styleUrl: './request-item.scss',
})
export class RequestItem implements AfterViewInit, OnDestroy {
  request = input.required<Request>();
  folderId = input.required<UUID>();
  margin_index = input<number>(0);
  private readonly requestElement = viewChild.required<ElementRef<HTMLButtonElement>>('requestElement');

  protected globalSelectionStore = inject(GlobalSelectionStore);
  protected currentRequestStore = inject(CurrentRequestStore);
  private readonly contextMenuService = inject(TreeContextMenuService);

  isSelected = computed(() => this.currentRequestStore.id() === this.request().id);
  isDragging = signal<boolean>(false);
  private cleanupDraggable?: () => void;

  ngAfterViewInit(): void {
    this.cleanupDraggable = draggable({
      element: this.requestElement().nativeElement,
      getInitialData: () => ({
        type: 'yaata/request',
        requestId: this.request().id,
        sourceFolderId: this.folderId(),
        collectionId: this.globalSelectionStore.selectedCollection?.()?.id,
      }),
      onDragStart: () => this.isDragging.set(true),
      onDrop: () => this.isDragging.set(false),
    });
  }

  ngOnDestroy(): void {
    this.cleanupDraggable?.();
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
