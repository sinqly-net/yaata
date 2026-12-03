import {Component, inject, viewChild} from '@angular/core';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {WorkspaceSelectionItem} from './workspace-selection-item/workspace-selection-item';
import {WorkspaceModal} from './workspace-modal/workspace-modal.component';
import {TooltipDirective} from 'directive/tooltip.directive';

@Component({
  selector: 'app-workspace-selection',
  imports: [
    WorkspaceSelectionItem,
    WorkspaceModal,
    TooltipDirective,
  ],
  templateUrl: './workspace-selection.html',
  styleUrl: './workspace-selection.scss',
})
export class WorkspaceSelection {
  globalSelectionStore = inject(GlobalSelectionStore);
  modal = viewChild(WorkspaceModal);

  openCreate() {
    this.modal()?.openCreate();
  }

}
