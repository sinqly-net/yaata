import {HttpErrorResponse, HttpRequest} from '@angular/common/http';
import {TestBed} from '@angular/core/testing';
import {throwError} from 'rxjs';
import {LanguageService} from 'services/language.service';
import {environment} from 'root/environments/environment';
import {authInterceptor} from './auth.interceptor';

describe('authInterceptor backend error translation', () => {
  const errorResponse = (detail: string, status = 400) => new HttpErrorResponse({
    error: {detail},
    status,
    statusText: 'Bad Request',
  });

  afterEach(() => TestBed.inject(LanguageService).setLanguage('de'));

  it('translates known backend details but preserves external and locked-resource responses', () => {
    const original = errorResponse('Workspace name cannot be empty');
    let translatedError: HttpErrorResponse | undefined;
    TestBed.runInInjectionContext(() => authInterceptor(
      new HttpRequest('GET', `${environment.backend_url}/workspace`),
      () => throwError(() => original),
    )).subscribe({error: error => translatedError = error as HttpErrorResponse});
    expect(translatedError?.error.detail).toBe('Der Workspace-Name darf nicht leer sein.');
    expect(translatedError?.status).toBe(400);

    const external = errorResponse('Workspace name cannot be empty');
    let externalError: HttpErrorResponse | undefined;
    TestBed.runInInjectionContext(() => authInterceptor(
      new HttpRequest('GET', 'https://third-party.example/api'),
      () => throwError(() => external),
    )).subscribe({error: error => externalError = error as HttpErrorResponse});
    expect(externalError?.error).toBe(external.error);

    const locked = errorResponse('A different lock detail', 423);
    let lockedError: HttpErrorResponse | undefined;
    TestBed.runInInjectionContext(() => authInterceptor(
      new HttpRequest('PUT', `${environment.backend_url}/request/request-id`, null),
      () => throwError(() => locked),
    )).subscribe({error: error => lockedError = error as HttpErrorResponse});
    expect(lockedError?.error).toBe(locked.error);
  });
});