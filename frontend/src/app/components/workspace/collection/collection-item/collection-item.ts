import {Component, computed, inject, input} from '@angular/core';
import {Collection} from 'types/Collection';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {Router} from '@angular/router';
import {Workspace} from 'types/Workspace';
import {I18nPipe} from 'pipes/i18n.pipe';

@Component({
  selector: 'app-collection-item',
  imports: [I18nPipe],
  templateUrl: './collection-item.html',
  styleUrl: './collection-item.scss',
})
export class CollectionItem {
  collection = input.required<Collection>();
  workspace = input.required<Workspace>();
  protected globalSelectionStore = inject(GlobalSelectionStore);
  private readonly router = inject(Router);

  isSelected = computed(() => {
    return this.globalSelectionStore.selectedCollection?.()?.id === this.collection().id;
  });

  protected selectCollection() {
    const exists = this.globalSelectionStore.selectCollection(this.collection().id);
    if (exists) {
      this.router.navigate(['workspace', this.workspace().id, 'collection', this.collection().id]);
    } else {
      this.router.navigate(['workspace']);
    }
  }
}
