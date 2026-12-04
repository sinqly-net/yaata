import {DOCUMENT} from '@angular/common';
import {inject, Injectable, signal} from '@angular/core';
import {TranslateService} from '@ngx-translate/core';
import {availableLanguages, translations, SupportedLanguage} from 'i18n/translations';

const STORAGE_KEY = 'yaata-language';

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

    this.setLanguage(this.getStoredLanguage());
  }

  setLanguage(language: string): void {
    if (!this.isSupportedLanguage(language)) return;

    this.currentLanguage.set(language);
    this.document.documentElement.lang = language;
    this.translate.use(language);

    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, language);
    } catch {
      // Storage may be unavailable in private browsing or restricted test environments.
    }
  }

  private getStoredLanguage(): SupportedLanguage {
    try {
      const stored = globalThis.localStorage?.getItem(STORAGE_KEY);
      return stored && this.isSupportedLanguage(stored) ? stored : 'de';
    } catch {
      return 'de';
    }
  }

  private isSupportedLanguage(language: string): language is SupportedLanguage {
    return availableLanguages.some(option => option.code === language);
  }
}