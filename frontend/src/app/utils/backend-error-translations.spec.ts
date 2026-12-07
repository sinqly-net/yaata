import {TestBed} from '@angular/core/testing';
import {TranslateService} from '@ngx-translate/core';
import {LanguageService} from 'services/language.service';
import {translations} from 'i18n/translations';
import {
  readBackendErrorMessage,
  translateBackendErrorPayload,
  translateBackendErrorText,
} from './backend-error-translations';

describe('backend error translations', () => {
  let translate: TranslateService;
  let language: LanguageService;

  beforeEach(() => {
    translate = TestBed.inject(TranslateService);
    language = TestBed.inject(LanguageService);
  });

  afterEach(() => language.setLanguage('de'));

  it('translates known backend messages using the active language', () => {
    expect(translateBackendErrorText('Workspace name cannot be empty', translate))
      .toBe('Der Workspace-Name darf nicht leer sein.');

    language.setLanguage('en');
    expect(translateBackendErrorText('Workspace name cannot be empty', translate))
      .toBe('The workspace name cannot be empty.');
  });

  it('interpolates dynamic values and translates Pydantic validation details', () => {
    language.setLanguage('de');
    expect(translateBackendErrorText("User with email 'user@example.com' not found", translate))
      .toBe('Es wurde kein Benutzer mit der E-Mail-Adresse „user@example.com“ gefunden.');

    const payload = {
      detail: [{
        type: 'value_error',
        msg: 'Value error, Environment name cannot be empty',
        input: ' ',
      }],
    };
    expect(translateBackendErrorPayload(payload, translate)).toEqual({
      detail: [{
        type: 'value_error',
        msg: 'Der Environment-Name darf nicht leer sein.',
        input: ' ',
      }],
    });

    const constrainedPayload = {
      detail: [{type: 'greater_than_equal', msg: 'Input should be greater than or equal to 1', ctx: {ge: 1}}],
    };
    expect(translateBackendErrorPayload(constrainedPayload, translate)).toEqual({
      detail: [{type: 'greater_than_equal', msg: 'Der Wert muss mindestens 1 sein.', ctx: {ge: 1}}],
    });
  });

  it('translates JSON error details from streaming HTTP failures', async () => {
    const response = new Response(JSON.stringify({detail: 'Request not found'}), {status: 404});
    await expect(readBackendErrorMessage(response, 'Fallback', translate))
      .resolves.toBe('Die Anfrage wurde nicht gefunden.');
  });

  it('preserves unknown external messages and their payload objects', () => {
    const payload = {detail: 'A third-party server returned an unknown message'};
    expect(translateBackendErrorText(payload.detail, translate)).toBe(payload.detail);
    expect(translateBackendErrorPayload(payload, translate)).toBe(payload);
  });

  it('keeps backend error keys and interpolation placeholders aligned by language', () => {
    const de: Record<string, string> = translations.de.service.backendErrors;
    const en: Record<string, string> = translations.en.service.backendErrors;
    expect(Object.keys(en).sort()).toEqual(Object.keys(de).sort());
    for (const key of Object.keys(de)) {
      expect(en[key].match(/{{\s*\w+\s*}}/g)?.sort() ?? [])
        .toEqual(de[key].match(/{{\s*\w+\s*}}/g)?.sort() ?? []);
    }
  });
});