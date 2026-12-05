import {ChangeDetectionStrategy, Component, effect, inject, OnDestroy, OnInit, untracked} from '@angular/core';
import {NavigationEnd, Router, RouterOutlet} from '@angular/router';
import {initFlowbite} from 'flowbite';
import {WorkspaceSelection} from 'components/workspace-selection/workspace-selection';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {LanguageService} from 'services/language.service';
import {WorkspaceCollaborationService} from 'services/workspace-collaboration.service';
import {CurrentRequestStore} from 'stores/current-request.store';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, WorkspaceSelection],
  templateUrl: './app.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './app.scss'
})
export class App implements OnInit, OnDestroy {
  private readonly router = inject(Router);
  private readonly selectionStore = inject(GlobalSelectionStore);
  private readonly collaboration = inject(WorkspaceCollaborationService);
  private readonly currentRequestStore = inject(CurrentRequestStore);
  protected readonly languageService = inject(LanguageService);

  constructor() {
    this.selectionStore.init();
    let activeWorkspaceId: string | undefined;
    effect(() => {
      const workspaceId = this.selectionStore.selectedWorkspace?.()?.workspace.id;
      untracked(() => {
        if (activeWorkspaceId && activeWorkspaceId !== workspaceId) this.currentRequestStore.clear();
        activeWorkspaceId = workspaceId;
        if (!workspaceId) {
          this.collaboration.disconnect();
          return;
        }
        this.collaboration.connect(workspaceId);
      });
    });
  }

  ngOnInit() {
    this.router.events.subscribe(event => {
      if (event instanceof NavigationEnd) {
        initFlowbite();
      }
    });
  }

  ngOnDestroy() {
    this.collaboration.disconnect();
  }
}
