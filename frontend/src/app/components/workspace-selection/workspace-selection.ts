import {Component, inject, viewChild} from '@angular/core';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {WorkspaceSelectionItem} from './workspace-selection-item/workspace-selection-item';
import {WorkspaceModal} from './workspace-modal/workspace-modal.component';
import {TooltipDirective} from 'directive/tooltip.directive';
import {I18nPipe} from 'pipes/i18n.pipe';
import {LanguageService} from 'services/language.service';

@Component({
  selector: 'app-workspace-selection',
  imports: [
    WorkspaceSelectionItem,
    WorkspaceModal,
    TooltipDirective,
    I18nPipe,
  ],
  templateUrl: './workspace-selection.html',
  styleUrl: './workspace-selection.scss',
})
export class WorkspaceSelection {
  globalSelectionStore = inject(GlobalSelectionStore);
  languageService = inject(LanguageService);
  modal = viewChild(WorkspaceModal);

  openCreate() {
    this.modal()?.openCreate();
  }

}
