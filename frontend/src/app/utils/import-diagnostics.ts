import {de} from '../i18n/de';

export type ImportErrorKey = `import.errors.${keyof typeof de.import.errors}`;
export type ImportWarningKey = `import.warnings.${keyof typeof de.import.warnings}`;
export type ImportParams = Record<string, string>;

export interface ImportWarning {
  key: ImportWarningKey;
  params: ImportParams;
}

function germanMessage(key: ImportErrorKey | ImportWarningKey, params: ImportParams): string {
  const [, category, name] = key.split('.');
  const messages = de.import[category as 'errors' | 'warnings'] as Record<string, string>;
  return messages[name].replace(/\{\{\s*(\w+)\s*}}/g, (placeholder, param: string) =>
    Object.hasOwn(params, param) ? params[param] : placeholder);
}

export class ImportError extends Error {
  constructor(public readonly key: ImportErrorKey, public readonly params: ImportParams = {}) {
    super(germanMessage(key, params));
    this.name = 'ImportError';
  }
}

export function importWarningMessage(warning: ImportWarning): string {
  return germanMessage(warning.key, warning.params);
}