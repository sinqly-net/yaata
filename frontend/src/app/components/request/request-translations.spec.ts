import {translations} from 'i18n/translations';

describe('request translations', () => {
  function flatten(value: object, prefix = ''): Record<string, string> {
    return Object.fromEntries(Object.entries(value).flatMap(([key, entry]) => {
      const path = prefix ? `${prefix}.${key}` : key;
      return typeof entry === 'string' ? [[path, entry]] : Object.entries(flatten(entry, path));
    }));
  }

  it('has matching semantic keys and interpolation parameters in both languages', () => {
    const de = flatten(translations.de.request, 'request');
    const en = flatten(translations.en.request, 'request');
    expect(Object.keys(en).sort()).toEqual(Object.keys(de).sort());
    for (const key of Object.keys(de)) {
      expect(key).toMatch(/^request(?:\.[A-Za-z][A-Za-z0-9]*)+$/);
      const parameters = (text: string) => (text.match(/{{\s*\w+\s*}}/g) ?? []).sort();
      expect(parameters(en[key])).toEqual(parameters(de[key]));
    }
  });
});