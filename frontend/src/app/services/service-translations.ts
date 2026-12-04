import {inject} from '@angular/core';
import {TranslateService} from '@ngx-translate/core';
import {LanguageService} from 'services/language.service';

export function injectServiceTranslations(): TranslateService {
  inject(LanguageService);
  return inject(TranslateService);
}