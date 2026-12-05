import {Component, ElementRef, effect, HostListener, inject, signal, viewChild} from '@angular/core';
import {dropTargetForElements} from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import {Request} from 'components/request/request';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {CurrentRequestStore} from 'stores/current-request.store';
import {FolderTree} from 'components/collection/folder-tree/folder-tree';
import {CollectionSelection} from 'components/workspace/collection/collection-selection.component';
import {TreeContextMenuComponent} from 'components/collection/tree-context-menu/tree-context-menu.component';
import {RequestModalComponent} from 'components/collection/tree-modals/request-modal/request-modal.component';
import {FolderModalComponent} from 'components/collection/tree-modals/folder-modal/folder-modal.component';
import {ConfirmActionType, ConfirmModalComponent} from 'components/collection/tree-modals/confirm-modal/confirm-modal.component';
import {TreeContextMenuService} from 'services/tree-context-menu.service';
import {RequestService} from 'services/request.service';
import {ActivatedRoute, Router} from '@angular/router';
import {Folder} from 'types/Folder';
import {Request as RequestType} from 'types/Request';
import {UUID} from 'types/UUID';
import {CollectionTransferModalComponent} from 'components/collection/collection-transfer-modal/collection-transfer-modal.component';
import {RequestMoveService} from 'services/request-move.service';
import {exportCollectionAsYaata} from 'utils/collection-transfer';
import {OpenApiLinkModalComponent} from 'components/collection/openapi-link-modal/openapi-link-modal.component';
import {orderFolders} from 'utils/tree-order';
import {I18nPipe} from 'pipes/i18n.pipe';
import {WorkspaceCollaborationService} from 'services/workspace-collaboration.service';

@Component({
  selector: 'app-collection',
  host: {
    class: 'flex-1 h-full min-h-0 flex flex-col overflow-hidden w-full'
  },
  imports: [
    Request,
    FolderTree,
    CollectionSelection,
    TreeContextMenuComponent,
    RequestModalComponent,
    FolderModalComponent,
    ConfirmModalComponent,
    CollectionTransferModalComponent,
    OpenApiLinkModalComponent,
    I18nPipe
  ],
  templateUrl: './collection.html',
  styleUrl: './collection.scss',
})
export class Collection {
  protected globalSelectionStore = inject(GlobalSelectionStore);
  protected currentRequestStore = inject(CurrentRequestStore);
  private readonly contextMenuService = inject(TreeContextMenuService);
  private readonly requestService = inject(RequestService);
  protected readonly requestMoveService = inject(RequestMoveService);
  protected readonly collaboration = inject(WorkspaceCollaborationService);
  private readonly router = inject(Router);
  private readonly activatedRoute = inject(ActivatedRoute);

  contextMenu = viewChild(TreeContextMenuComponent);
  requestModal = viewChild(RequestModalComponent);
  folderModal = viewChild(FolderModalComponent);
  confirmModal = viewChild(ConfirmModalComponent);
  collectionTransferModal = viewChild(CollectionTransferModalComponent);
  openApiLinkModal = viewChild(OpenApiLinkModalComponent);
  private readonly actionMenuTrigger = viewChild<ElementRef<HTMLButtonElement>>('actionMenuTrigger');
  private readonly actionMenu = viewChild<ElementRef<HTMLDivElement>>('actionMenu');
  private readonly collectionRootDropTarget = viewChild<ElementRef<HTMLElement>>('collectionRootDropTarget');

  isSidebarOpen = signal<boolean>(true);
  isActionsMenuOpen = signal<boolean>(false);

  constructor() {
    this.activatedRoute.params.subscribe(params => {
      const collectionId = params['collection_id'];
      const exists = this.globalSelectionStore.selectCollection(collectionId);
      if (!collectionId || !exists) {
        this.router.navigate(['']);
        return;
      }
    });

    effect(() => {
      const fEvent = this.contextMenuService.folderMenuEvent();
      if (fEvent) {
        this.contextMenu()?.openForFolder(fEvent.event, fEvent.folder);
        this.contextMenuService.folderMenuEvent.set(null);
      }
    });

    effect(() => {
      const rEvent = this.contextMenuService.requestMenuEvent();
      if (rEvent) {
        this.contextMenu()?.openForRequest(rEvent.event, rEvent.request);
        this.contextMenuService.requestMenuEvent.set(null);
      }
    });

    effect((onCleanup) => {
      const element = this.collectionRootDropTarget()?.nativeElement;
      if (!element) return;

      onCleanup(dropTargetForElements({
        element,
        canDrop: ({source, input}) => {
          const data = source.data;
          const collectionId = this.globalSelectionStore.selectedCollection?.()?.id;
          if (data['type'] !== 'yaata/tree-item'
            || data['itemType'] !== 'folder'
            || typeof data['itemId'] !== 'string'
            || !collectionId
            || data['collectionId'] !== collectionId
            || this.requestMoveService.isMoving()) return false;
          const hovered = typeof document.elementFromPoint === 'function'
            ? document.elementFromPoint(input.clientX, input.clientY)
            : null;
          return !hovered?.closest('[data-tree-item]');
        },
        onDrop: ({source}) => {
          const data = source.data;
          const collectionId = this.globalSelectionStore.selectedCollection?.()?.id;
          if (typeof data['itemId'] !== 'string' || !collectionId) return;
          const rootFolders = orderFolders(this.globalSelectionStore.selectedCollection?.()?.folders ?? []);
          void this.requestMoveService.moveTreeItem('folder', data['itemId'] as UUID, null, rootFolders.length, collectionId);
        },
      }));
    });
  }

  protected getOrderedRootFolders(folders: Folder[]): Folder[] {
    return orderFolders(folders);
  }

  toggleSidebar() {
    this.isSidebarOpen.update(open => !open);
  }

  openImportModal(): void {
    this.collectionTransferModal()?.open();
  }

  toggleActionsMenu(): void {
    this.isActionsMenuOpen.update(open => !open);
    if (this.isActionsMenuOpen()) {
      queueMicrotask(() => this.actionMenu()?.nativeElement.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus());
    }
  }

  closeActionsMenu(restoreFocus = false): void {
    this.isActionsMenuOpen.set(false);
    if (restoreFocus) this.actionMenuTrigger()?.nativeElement.focus();
  }

  openImportFromMenu(): void {
    this.closeActionsMenu();
    this.openImportModal();
  }

  exportCollectionFromMenu(): void {
    this.closeActionsMenu();
    this.exportCollection();
  }

  createRequestFromMenu(): void {
    this.closeActionsMenu();
    this.openNewRequestModal();
  }

  createFolderFromMenu(): void {
    this.closeActionsMenu();
    this.openNewFolderModal();
  }

  onActionMenuTriggerKeydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!this.isActionsMenuOpen()) this.toggleActionsMenu();
      else this.actionMenu()?.nativeElement.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus();
    }
  }

  onActionsMenuKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.closeActionsMenu(true);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const buttons = Array.from(this.actionMenu()?.nativeElement.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []);
    if (!buttons.length) return;
    event.preventDefault();
    const currentIndex = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const nextIndex = event.key === 'Home' ? 0
      : event.key === 'End' ? buttons.length - 1
        : (currentIndex + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[nextIndex].focus();
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    if (!this.isActionsMenuOpen()) return;
    const target = event.target;
    if (target instanceof Node
      && !this.actionMenu()?.nativeElement.contains(target)
      && !this.actionMenuTrigger()?.nativeElement.contains(target)) {
      this.closeActionsMenu();
    }
  }

  @HostListener('document:keydown', ['$event'])
  onDocumentKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && this.isActionsMenuOpen()) this.closeActionsMenu(true);
  }

  exportCollection(): void {
    const collection = this.globalSelectionStore.selectedCollection?.();
    if (!collection) return;

    const filename = `${collection.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_') || 'collection'}.yaata-collection.json`;
    const file = new Blob([JSON.stringify(exportCollectionAsYaata(collection), null, 2)], {type: 'application/json'});
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  clearMoveError(): void {
    this.requestMoveService.clearError();
  }


  openNewRequestModal(targetFolder?: Folder) {
    const folders = this.globalSelectionStore.selectedCollection?.()?.folders;
    const flatFolders = this.contextMenuService.flattenFolders(folders);

    if (flatFolders.length === 0) {
      const colId = this.globalSelectionStore.selectedCollection?.()?.id;
      if (colId) {
        this.folderModal()?.openCreate(colId);
      }
      return;
    }

    const defaultFolderId = (targetFolder?.id ?? flatFolders[0].id) as UUID;
    this.requestModal()?.openCreate(defaultFolderId, flatFolders as Array<{ id: UUID; name: string }>);
  }

  openNewFolderModal(parentFolder?: Folder) {
    const colId = this.globalSelectionStore.selectedCollection?.()?.id;
    if (!colId) return;
    this.folderModal()?.openCreate(colId, parentFolder);
  }

  handleRenameFolder(folder: Folder) {
    this.folderModal()?.openRename(folder);
  }

  handleDissolveFolder(folder: Folder) {
    this.confirmModal()?.openDissolveFolder(folder);
  }

  handleDeleteFolder(folder: Folder) {
    this.confirmModal()?.openDeleteFolder(folder);
  }

  manageOpenApiLink(folder: Folder): void {
    this.openApiLinkModal()?.openForFolder(folder);
  }

  onOpenApiLinkChanged(): void {
    this.globalSelectionStore.reloadWorkspaces();
  }

  handleRenameRequest(request: RequestType) {
    this.requestModal()?.openRename(request);
  }

  handleDuplicateRequest(request: RequestType) {
    this.requestService.duplicateRequest(request.id).subscribe({
      next: (cloned) => {
        this.globalSelectionStore.reloadWorkspaces();
        this.currentRequestStore.setRequest(cloned);
      }
    });
  }

  handleDeleteRequest(request: RequestType) {
    this.confirmModal()?.openDeleteRequest(request);
  }

  onRequestSaved(req: RequestType) {
    this.globalSelectionStore.reloadWorkspaces();
    this.currentRequestStore.setRequest(req);
  }

  onFolderSaved() {
    this.globalSelectionStore.reloadWorkspaces();
  }

  onActionConfirmed(event: { action: ConfirmActionType; id: UUID }) {
    if (event.action === 'delete_request' && this.currentRequestStore.id() === event.id) {
      this.currentRequestStore.clear();
    }
    this.globalSelectionStore.reloadWorkspaces();
  }
}
