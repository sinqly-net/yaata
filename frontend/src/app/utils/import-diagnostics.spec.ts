import {TranslateDefaultParser} from '@ngx-translate/core';
import {translations} from '../i18n/translations';
import {ImportError, importWarningMessage} from './import-diagnostics';

describe('import diagnostics', () => {
  it('has the same keys and placeholders in both languages', () => {
    for (const category of ['errors', 'warnings'] as const) {
      const german = translations.de.import[category];
      const english = translations.en.import[category];
      expect(Object.keys(german).sort()).toEqual(Object.keys(english).sort());
      for (const key of Object.keys(german) as (keyof typeof german)[]) {
        const placeholders = (text: string) => [...text.matchAll(/\{\{\s*(\w+)\s*}}/g)]
          .map(match => match[1]).sort();
        expect(placeholders(german[key])).toEqual(placeholders(english[key]));
      }
    }
  });

  it('interpolates values once, including literal placeholders and replacement characters', () => {
    const error = new ImportError('import.errors.openApiExternalReference', {reference: '$& {{variableName}}'});
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('ImportError');
    expect(error.message).toBe('Externe OpenAPI-Referenz wird nicht unterstützt: $& {{variableName}}');
    const parser = new TranslateDefaultParser();
    const warning = {key: 'import.warnings.unsupportedMethod' as const, params: {method: '{{name}}', name: '$&'}};
    expect(importWarningMessage(warning)).toBe('HTTP-Methode „{{name}}“ für „$&“ wird nicht unterstützt und wurde zu GET geändert.');
    expect(parser.interpolate(translations.en.import.warnings.unsupportedMethod, warning.params))
      .toBe('HTTP method “{{name}}” for “$&” is not supported and was changed to GET.');
    expect(parser.interpolate(translations.en.import.warnings.collectionVariables, {variables: '{{Variablen}}'}))
      .toBe('Collection variables are not imported; existing {{Variablen}} remain in the request text.');
  });
});