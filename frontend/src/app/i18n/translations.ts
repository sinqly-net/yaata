import {de} from './de';
import {en} from './en';

export const availableLanguages = [
  {code: 'de', label: 'Deutsch'},
  {code: 'en', label: 'English'},
] as const;

export type SupportedLanguage = (typeof availableLanguages)[number]['code'];

export const translations = {
  de,
  en,
} as const satisfies Record<SupportedLanguage, object>;