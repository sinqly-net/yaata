import {DOCUMENT} from '@angular/common';
import {ChangeDetectionStrategy, Component} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {TranslateService} from '@ngx-translate/core';
import {translations} from 'i18n/translations';
import {I18nPipe} from 'pipes/i18n.pipe';
import {LanguageService} from './language.service';

@Component({
  imports: [I18nPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<span>{{ 'common.entries.activeCount' | i18n: {active: 1, total: 3} }}</span>`,
})
class TranslationHost {}

describe('LanguageService', () => {
  let storage: Map<string, string>;

  beforeEach(() => {
    storage = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    });
    TestBed.configureTestingModule({});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('defaults to German and falls back for unsupported saved languages', () => {
    storage.set('yaata-language', 'invalid');
    const language = TestBed.inject(LanguageService);
    const translate = TestBed.inject(TranslateService);

    expect(language.currentLanguage()).toBe('de');
    expect(TestBed.inject(DOCUMENT).documentElement.lang).toBe('de');
    expect(translate.instant('common.entries.add')).toBe('Eintrag hinzufügen');
  });

  it('restores a supported language and ignores unsupported choices', () => {
    storage.set('yaata-language', 'en');
    const language = TestBed.inject(LanguageService);

    expect(language.currentLanguage()).toBe('en');
    expect(TestBed.inject(TranslateService).instant('common.entries.add')).toBe('Add entry');
    language.setLanguage('xx');
    expect(language.currentLanguage()).toBe('en');
    expect(storage.get('yaata-language')).toBe('en');
  });

  it('updates existing OnPush views, document language and stored choice', () => {
    const fixture = TestBed.createComponent(TranslationHost);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('1 / 3 aktiv');

    TestBed.inject(LanguageService).setLanguage('en');
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('1 / 3 active');
    expect(TestBed.inject(DOCUMENT).documentElement.lang).toBe('en');
    expect(storage.get('yaata-language')).toBe('en');
  });

  it('handles unavailable storage', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('unavailable'); },
      setItem: () => { throw new Error('unavailable'); },
    });
    const language = TestBed.inject(LanguageService);
    language.setLanguage('en');
    expect(language.currentLanguage()).toBe('en');
  });

  it('falls back to German when a translation is missing', () => {
    const language = TestBed.inject(LanguageService);
    const translate = TestBed.inject(TranslateService);
    translate.set('test.fallback', 'Deutscher Text', 'de');
    language.setLanguage('en');
    expect(translate.instant('test.fallback')).toBe('Deutscher Text');
  });

  it('keeps catalog keys and interpolation parameters consistent across languages', () => {
    function flatten(value: object, prefix = ''): Record<string, string> {
      return Object.entries(value).reduce<Record<string, string>>((result, [key, entry]) => {
        const path = prefix ? `${prefix}.${key}` : key;
        if (typeof entry === 'string') result[path] = entry;
        else Object.assign(result, flatten(entry, path));
        return result;
      }, {});
    }
    const german = flatten(translations.de);
    const placeholders = (text: string) => [...text.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map(match => match[1]).sort();
    for (const key of Object.keys(german)) {
      expect(key).toMatch(/^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)+$/);
    }
    for (const [language, catalog] of Object.entries(translations)) {
      const localized = flatten(catalog);
      expect(Object.keys(localized).sort(), language).toEqual(Object.keys(german).sort());
      for (const key of Object.keys(german)) {
        expect(placeholders(localized[key]), `${language}: ${key}`).toEqual(placeholders(german[key]));
      }
    }
  });
});