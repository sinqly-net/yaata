import {translations} from 'i18n/translations';

describe('collection translations', () => {
  it('has matching keys and interpolation parameters for both languages', () => {
    const flatten = (value: object, prefix = ''): Record<string, string> => Object.fromEntries(
      Object.entries(value).flatMap(([key, child]) => {
        const path = prefix ? `${prefix}.${key}` : key;
        return typeof child === 'string' ? [[path, child]] : Object.entries(flatten(child, path));
      }),
    );
    const de = flatten(translations.de.collection, 'collection');
    const en = flatten(translations.en.collection, 'collection');

    expect(Object.keys(en).sort()).toEqual(Object.keys(de).sort());
    for (const key of Object.keys(de)) {
      const placeholders = (text: string) => [...text.matchAll(/{{\s*(\w+)\s*}}/g)]
        .map(match => match[1]).sort();
      expect(placeholders(en[key]), key).toEqual(placeholders(de[key]));
    }
  });
});