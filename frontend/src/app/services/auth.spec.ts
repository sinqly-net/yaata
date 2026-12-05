import {provideHttpClient} from '@angular/common/http';
import {HttpTestingController, provideHttpClientTesting} from '@angular/common/http/testing';
import {TestBed} from '@angular/core/testing';
import {provideTranslateService} from '@ngx-translate/core';
import {Auth} from './auth';
import {LanguageService} from './language.service';
import {environment} from 'root/environments/environment';

describe('Auth', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideTranslateService({fallbackLang: 'de'}),
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('loads the profile language during application initialization', async () => {
    const auth = TestBed.inject(Auth);
    const initialization = auth.init();
    http.expectOne(`${environment.backend_url}/auth/me`).flush({
      id: 'user-id', name: 'Test User', email: 'user@example.test', language: 'en',
    });

    await initialization;

    expect(auth.currentUser?.language).toBe('en');
    expect(TestBed.inject(LanguageService).currentLanguage()).toBe('en');
  });

  it('falls back to German when the profile contains an unsupported language', async () => {
    const auth = TestBed.inject(Auth);
    const initialization = auth.init();
    http.expectOne(`${environment.backend_url}/auth/me`).flush({
      id: 'user-id', name: 'Test User', email: 'user@example.test', language: 'fr',
    });

    await initialization;

    expect(auth.currentUser?.language).toBe('fr');
    expect(TestBed.inject(LanguageService).currentLanguage()).toBe('de');
  });

  it('persists the selected language and applies it after the server confirms the update', async () => {
    const auth = TestBed.inject(Auth);
    const updating = auth.updateLanguage('en');
    const request = http.expectOne(`${environment.backend_url}/auth/me`);

    expect(request.request.method).toBe('PUT');
    expect(request.request.body).toEqual({language: 'en'});
    request.flush({id: 'user-id', name: 'Test User', email: 'user@example.test', language: 'en'});
    await updating;

    expect(auth.currentUser?.language).toBe('en');
    expect(TestBed.inject(LanguageService).currentLanguage()).toBe('en');
  });

  it('does not change the active language when the server rejects an update', async () => {
    const auth = TestBed.inject(Auth);
    auth.currentUser = {
      id: 'user-id', name: 'Test User', email: 'user@example.test', language: 'de', created_at: new Date(),
    };
    const updating = auth.updateLanguage('en');
    http.expectOne(`${environment.backend_url}/auth/me`).flush({}, {status: 500, statusText: 'Server error'});

    await expect(updating).rejects.toBeTruthy();

    expect(auth.currentUser?.language).toBe('de');
    expect(TestBed.inject(LanguageService).currentLanguage()).toBe('de');
  });
});