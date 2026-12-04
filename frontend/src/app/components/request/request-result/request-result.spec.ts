import {ComponentFixture, TestBed} from '@angular/core/testing';
import {RequestResult} from './request-result';
import {CurrentRequestStore} from 'stores/current-request.store';
import {provideHttpClient} from '@angular/common/http';
import {provideHttpClientTesting} from '@angular/common/http/testing';
import {RequestHistory} from 'types/RequestHistory';
import {patchState} from '@ngrx/signals';
import {vi} from 'vitest';

describe('RequestResult', () => {
  let component: RequestResult;
  let fixture: ComponentFixture<RequestResult>;
  let requestStore: any;

  const mockResult: RequestHistory = {
    id: 'hist-1234',
    ok: true,
    status: 200,
    status_text: 'OK',
    headers: {
      'content-type': 'application/json',
    },
    body: {
      message: 'Hello World',
    },
    error: null,
    request_data: {
      id: 'req-1234',
      name: 'Get Greeting',
      url: 'https://api.example.com/greeting',
      method: 'GET',
    },
    duration_ms: 42,
    request_id: 'req-1234',
    created_at: new Date(),
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [RequestResult],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    }).compileComponents();

    requestStore = TestBed.inject(CurrentRequestStore);
    fixture = TestBed.createComponent(RequestResult);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create RequestResult component', () => {
    expect(component).toBeTruthy();
    expect(component.activeTab()).toBe('body');
  });

  it('should switch tabs', () => {
    component.selectTab('headers');
    expect(component.activeTab()).toBe('headers');

    component.selectTab('snapshot');
    expect(component.activeTab()).toBe('snapshot');

    component.selectTab('history');
    expect(component.activeTab()).toBe('history');
  });

  it('shows the normal loading state until a stream is available', () => {
    patchState(requestStore, {isExecuting: true, stream: null, result: null});
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Führe Anfrage sicher');
    patchState(requestStore, {stream: {status: 'running', statusCode: 200, headers: {}, text: '', truncated: false, error: null}});
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('Führe Anfrage sicher');
    expect(fixture.nativeElement.textContent).toContain('Live');
  });

  it('shows a live stream as incremental plain text and exposes its headers and cancellation', () => {
    const stream = {
      status: 'running' as const,
      statusCode: 200,
      headers: {'content-type': 'text/event-stream', 'x-stream': 'active'},
      text: 'data: first\n\n',
      truncated: false,
      error: null,
    };
    patchState(requestStore, {stream, isExecuting: true});
    const cancelSpy = vi.spyOn(requestStore, 'cancelExecution');
    fixture.detectChanges();

    const element: HTMLElement = fixture.nativeElement;
    expect(element.textContent).toContain('Stream');
    expect(element.textContent).toContain('200');
    expect(element.textContent).toContain('Live');
    expect(element.textContent).not.toContain('Führe Anfrage sicher');
    expect(element.querySelector('pre')?.textContent).toBe('data: first\n\n');

    patchState(requestStore, {stream: {...stream, text: 'data: first\n\ndata: <b>second</b>\n\n'}});
    fixture.detectChanges();
    expect(element.querySelector('pre')?.textContent).toBe('data: first\n\ndata: <b>second</b>\n\n');
    expect(element.querySelector('pre b')).toBeNull();

    const headersTab = Array.from(element.querySelectorAll('app-tab-item button'))
      .find(button => button.textContent?.includes('Headers')) as HTMLButtonElement;
    headersTab.click();
    fixture.detectChanges();
    expect(element.textContent).toContain('x-stream');
    expect(element.textContent).toContain('active');
    const cancelButton = Array.from(element.querySelectorAll('button'))
      .find(button => button.textContent?.includes('Abbrechen')) as HTMLButtonElement;
    expect(cancelButton).toBeTruthy();
    cancelButton.click();
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    fixture.detectChanges();
    expect(element.textContent).toContain('Abgebrochen');
    expect(element.textContent).toContain('x-stream');
    expect(Array.from(element.querySelectorAll('button')).some(button => button.textContent?.includes('Abbrechen'))).toBe(false);
  });

  it('shows finished stream states, errors and truncation without a cancel button', () => {
    const stream = {statusCode: 503, headers: {}, text: 'partial', truncated: true, error: 'Verbindung fehlgeschlagen'};
    for (const [status, label] of [['ended', 'Beendet'], ['cancelled', 'Abgebrochen'], ['error', 'Fehler']] as const) {
      patchState(requestStore, {stream: {...stream, status}, isExecuting: false});
      fixture.detectChanges();
      const element: HTMLElement = fixture.nativeElement;
      expect(element.textContent).toContain(label);
      expect(element.textContent).toContain('503');
      expect(element.textContent).toContain('Verbindung fehlgeschlagen');
      expect(element.textContent).toContain('gekürzt');
      expect(element.textContent).toContain('partial');
      expect(Array.from(element.querySelectorAll('button')).some(button => button.textContent?.includes('Abbrechen'))).toBe(false);
    }
  });

  it('keeps a selected history result visible while execution continues', () => {
    patchState(requestStore, {
      stream: {status: 'running', statusCode: 200, headers: {}, text: 'live data', truncated: false, error: null},
      isExecuting: true,
      executionHistory: [mockResult],
    });
    vi.spyOn(requestStore, 'selectHistoryItem').mockImplementation((item: unknown) => {
      const historyItem = item as RequestHistory;
      patchState(requestStore, {stream: null, result: historyItem, selectedHistoryId: historyItem.id});
    });
    component.selectTab('history');
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    const entry = element.querySelector('.cursor-pointer.flex.items-center.justify-between') as HTMLElement;
    expect(entry).toBeTruthy();
    entry.click();
    fixture.detectChanges();
    component.selectTab('body');
    fixture.detectChanges();
    expect(element.textContent).not.toContain('Führe Anfrage sicher');
    expect(element.textContent).not.toContain('live data');
    expect(component.formattedBody()).toContain('Hello World');
    expect(element.querySelector('app-json-editor')).not.toBeNull();
  });

  it('shows the selected history result and headers instead of the stream', () => {
    patchState(requestStore, {
      stream: {status: 'running', statusCode: 200, headers: {'x-stream': 'active'}, text: 'live data', truncated: false, error: null},
      isExecuting: true,
      executionHistory: [mockResult],
    });
    component.selectTab('history');
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    const entry = element.querySelector('.cursor-pointer.flex.items-center.justify-between') as HTMLElement;
    entry.click();
    fixture.detectChanges();
    expect(element.textContent).not.toContain('Stream');
    component.selectTab('headers');
    fixture.detectChanges();
    expect(element.textContent).toContain('application/json');
    expect(element.textContent).not.toContain('x-stream');
  });

  it('should render response body when result is present and detect JSON', () => {
    requestStore.setRequest({
      id: 'req-1234',
      name: 'Get Greeting',
      url: 'https://api.example.com/greeting',
      method: 'GET',
      headers: [],
      query_params: [],
      body: {},
      created_at: new Date(),
    });
    requestStore.selectHistoryItem(mockResult);
    fixture.detectChanges();

    expect(component.detectedType()).toBe('json');
    expect(component.formattedBody()).toContain('Hello World');
    expect(component.responseSizeFormatted()).not.toBe('0 B');
  });

  it('should auto-detect XML response', () => {
    const xmlResult: RequestHistory = {
      ...mockResult,
      headers: {'content-type': 'application/xml'},
      body: '<response><status>ok</status></response>'
    };
    requestStore.selectHistoryItem(xmlResult);
    fixture.detectChanges();

    expect(component.detectedType()).toBe('xml');
    expect(component.formattedBody()).toContain('<status>ok</status>');
  });

  it('should auto-detect HTML response', () => {
    const htmlResult: RequestHistory = {
      ...mockResult,
      headers: {'content-type': 'text/html'},
      body: '<!DOCTYPE html><html><body><h1>Title</h1></body></html>'
    };
    requestStore.selectHistoryItem(htmlResult);
    fixture.detectChanges();

    expect(component.detectedType()).toBe('html');
  });

  it('should auto-detect Image response', () => {
    const imageResult: RequestHistory = {
      ...mockResult,
      headers: {'content-type': 'image/png'},
      body: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    };
    requestStore.selectHistoryItem(imageResult);
    fixture.detectChanges();

    expect(component.detectedType()).toBe('image');
    expect(component.imageSrc()).toContain('data:image/png;base64');
  });

  it('should provide correct responseLanguage and displayBody for pretty and raw modes', () => {
    requestStore.selectHistoryItem(mockResult);
    fixture.detectChanges();

    expect(component.responseLanguage()).toBe('json');
    expect(component.displayBody()).toContain('Hello World');

    component.setViewMode('raw');
    expect(component.responseLanguage()).toBe('plaintext');
    expect(component.displayBody()).toBe(JSON.stringify(mockResult.body));
  });

  it('should copy body to clipboard', async () => {
    requestStore.selectHistoryItem(mockResult);
    fixture.detectChanges();

    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: writeTextMock,
      },
      configurable: true,
    });

    component.copyBody();

    expect(writeTextMock).toHaveBeenCalledWith(component.formattedBody());
  });
});
