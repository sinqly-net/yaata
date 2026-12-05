import {DOCUMENT} from '@angular/common';
import {inject, Injectable, signal} from '@angular/core';
import {TranslateService} from '@ngx-translate/core';
import {availableLanguages, translations, SupportedLanguage} from 'i18n/translations';

@Injectable({providedIn: 'root'})
export class LanguageService {
  private readonly translate = inject(TranslateService);
  private readonly document = inject(DOCUMENT);

  readonly availableLanguages = availableLanguages;
  readonly currentLanguage = signal<SupportedLanguage>('de');

  constructor() {
    this.translate.addLangs(availableLanguages.map(language => language.code));
    for (const language of availableLanguages) {
      this.translate.setTranslation(language.code, translations[language.code]);
    }
    this.translate.setFallbackLang('de');
    this.setLanguage('de');
  }

  setLanguage(language: string): void {
    const selectedLanguage = this.isSupportedLanguage(language) ? language : 'de';

    this.currentLanguage.set(selectedLanguage);
    this.document.documentElement.lang = selectedLanguage;
    this.translate.use(selectedLanguage);
  }

  private isSupportedLanguage(language: string): language is SupportedLanguage {
    return availableLanguages.some(option => option.code === language);
  }
}