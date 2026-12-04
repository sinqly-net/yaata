import {Component, ElementRef, HostListener, computed, inject, output, signal} from '@angular/core';
import {Router} from '@angular/router';
import {Collection} from 'types/Collection';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {TooltipDirective} from 'directive/tooltip.directive';
import {I18nPipe} from 'pipes/i18n.pipe';

@Component({
  selector: 'app-collection-select',
  imports: [TooltipDirective, I18nPipe],
  templateUrl: './collection-select.component.html',
  styleUrl: './collection-select.component.scss',
})
export class CollectionSelectComponent {
  private readonly elementRef = inject(ElementRef);
  private readonly router = inject(Router);
  protected readonly globalSelectionStore = inject(GlobalSelectionStore);

  readonly collections = computed(() => this.globalSelectionStore.selectedWorkspace?.()?.workspace?.collections ?? []);
  readonly selectedCollection = computed(() => {
    const selectedCollectionId = this.globalSelectionStore.selectedCollection?.()?.id;
    return this.collections().find(collection => collection.id === selectedCollectionId) ?? null;
  });
  readonly isOpen = signal<boolean>(false);
  readonly focusedIndex = signal<number>(-1);
  readonly createCollection = output<void>();

  openCreate() {
    this.closeDropdown();
    this.createCollection.emit();
  }

  toggleDropdown() {
    if (this.collections().length === 0) return;

    const nextState = !this.isOpen();
    this.isOpen.set(nextState);
    if (nextState) {
      const selectedIndex = this.collections().findIndex(collection => collection.id === this.selectedCollection()?.id);
      this.focusedIndex.set(selectedIndex >= 0 ? selectedIndex : 0);
    } else {
      this.focusedIndex.set(-1);
    }
  }

  closeDropdown() {
    this.isOpen.set(false);
    this.focusedIndex.set(-1);
  }

  selectCollection(collection: Collection) {
    const workspaceId = this.globalSelectionStore.selectedWorkspace?.()?.workspace?.id;
    if (!workspaceId || !this.collections().some(item => item.id === collection.id)) return;

    const selected = this.globalSelectionStore.selectCollection(collection.id);
    if (!selected) return;

    this.closeDropdown();
    this.router.navigate(['workspace', workspaceId, 'collection', collection.id]);
  }

  onKeydown(event: KeyboardEvent) {
    const collections = this.collections();
    if (collections.length === 0) return;

    if (!this.isOpen()) {
      if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        this.toggleDropdown();
      }
      return;
    }

    switch (event.key) {
      case 'Escape':
        event.preventDefault();
        this.closeDropdown();
        break;
      case 'ArrowDown':
        event.preventDefault();
        this.focusedIndex.update(index => (index + 1) % collections.length);
        break;
      case 'ArrowUp':
        event.preventDefault();
        this.focusedIndex.update(index => (index - 1 + collections.length) % collections.length);
        break;
      case 'Home':
        event.preventDefault();
        this.focusedIndex.set(0);
        break;
      case 'End':
        event.preventDefault();
        this.focusedIndex.set(collections.length - 1);
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        if (this.focusedIndex() >= 0 && this.focusedIndex() < collections.length) {
          this.selectCollection(collections[this.focusedIndex()]);
        }
        break;
      case 'Tab':
        this.closeDropdown();
        break;
    }
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent) {
    if (this.isOpen() && !this.elementRef.nativeElement.contains(event.target)) {
      this.closeDropdown();
    }
  }
}