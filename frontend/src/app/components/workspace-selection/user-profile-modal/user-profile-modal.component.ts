import {Component, inject, signal} from '@angular/core';
import {Auth} from 'services/auth';
import {LanguageService} from 'services/language.service';
import {I18nPipe} from 'pipes/i18n.pipe';

@Component({
  selector: 'app-user-profile-modal',
  imports: [I18nPipe],
  templateUrl: './user-profile-modal.component.html',
})
export class UserProfileModal {
  readonly auth = inject(Auth);
  readonly languageService = inject(LanguageService);
  readonly isOpen = signal(false);
  readonly selectedLanguage = signal('de');
  readonly isSaving = signal(false);
  readonly errorKey = signal<string | null>(null);

  open(): void {
    this.selectedLanguage.set(this.languageService.currentLanguage());
    this.errorKey.set(null);
    this.isOpen.set(true);
  }

  close(): void {
    if (this.isSaving()) return;
    this.isOpen.set(false);
    this.errorKey.set(null);
  }

  selectLanguage(event: Event): void {
    this.selectedLanguage.set((event.target as HTMLSelectElement).value);
  }

  async save(): Promise<void> {
    if (this.isSaving()) return;
    this.isSaving.set(true);
    this.errorKey.set(null);

    try {
      await this.auth.updateLanguage(this.selectedLanguage());
      this.isOpen.set(false);
    } catch {
      this.errorKey.set('workspace.profile.saveError');
    } finally {
      this.isSaving.set(false);
    }
  }
}