import {HttpErrorResponse, HttpInterceptorFn} from '@angular/common/http';
import {catchError, throwError} from 'rxjs';
import {environment} from 'root/environments/environment';
import {injectServiceTranslations} from 'services/service-translations';
import {translateBackendErrorPayload} from 'utils/backend-error-translations';

export function readCookie(name: string): string | null {
  const match = document.cookie.match(new RegExp(`(^| )${name}=([^;]+)`));
  return match ? decodeURIComponent(match[2]) : null;
}

export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const translate = injectServiceTranslations();
  const csrfToken = readCookie('csrf_token');
  const headers: Record<string, string> = {};
  if (csrfToken && req.method !== 'GET') {
    headers['X-CSRF-Token'] = csrfToken;
  }

  return next(
    req.clone({withCredentials: true, setHeaders: headers})
  ).pipe(
    catchError(err => {
      if (err.status === 401) {
        window.location.href = `${environment.backend_url}/auth/login`;
      }
      if (err instanceof HttpErrorResponse
        && err.status !== 423
        && req.url.startsWith(environment.backend_url)) {
        const translatedBody = translateBackendErrorPayload(err.error, translate);
        if (translatedBody !== err.error) {
          err = new HttpErrorResponse({
            error: translatedBody,
            headers: err.headers,
            status: err.status,
            statusText: err.statusText,
            url: err.url || undefined,
          });
        }
      }
      return throwError(() => err);
    })
  );
};
