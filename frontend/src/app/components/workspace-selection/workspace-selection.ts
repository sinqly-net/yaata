import {Component, inject, viewChild} from '@angular/core';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {WorkspaceSelectionItem} from './workspace-selection-item/workspace-selection-item';
import {WorkspaceModal} from './workspace-modal/workspace-modal.component';
import {TooltipDirective} from 'directive/tooltip.directive';
import {I18nPipe} from 'pipes/i18n.pipe';
import {UserProfileModal} from './user-profile-modal/user-profile-modal.component';

@Component({
  selector: 'app-workspace-selection',
  imports: [
    WorkspaceSelectionItem,
    WorkspaceModal,
    UserProfileModal,
    TooltipDirective,
    I18nPipe,
  ],
  templateUrl: './workspace-selection.html',
  styleUrl: './workspace-selection.scss',
})
export class WorkspaceSelection {
  globalSelectionStore = inject(GlobalSelectionStore);
  modal = viewChild(WorkspaceModal);
  profileModal = viewChild(UserProfileModal);

  openCreate() {
    this.modal()?.openCreate();
  }

  openProfile() {
    this.profileModal()?.open();
  }

}
