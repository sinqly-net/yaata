import {Pipe, PipeTransform, inject} from '@angular/core';
import {TranslateService} from '@ngx-translate/core';
import {LanguageService} from 'services/language.service';

@Pipe({
  name: 'i18n',
  standalone: true,
  pure: false,
})
export class I18nPipe implements PipeTransform {
  private readonly translate = inject(TranslateService);
  private readonly languageService = inject(LanguageService);

  transform(key: string, params?: Record<string, unknown>): string {
    this.languageService.currentLanguage();
    const result = this.translate.instant(key, params);
    return typeof result === 'string' ? result : key;
  }
}