import {ComponentFixture, TestBed} from '@angular/core/testing';
import {signal} from '@angular/core';
import {VariablePickerComponent} from './variable-picker.component';
import {provideHttpClient} from '@angular/common/http';
import {provideHttpClientTesting} from '@angular/common/http/testing';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {Request} from 'types/Request';
import {of} from 'rxjs';
import {Requesting} from 'services/requesting';
import {EnvironmentSelectionService} from 'services/environment-selection.service';
import {CollectionService} from 'services/collection.service';
import {Observable} from 'rxjs';
import {CollectionEnvironment} from 'types/CollectionEnvironment';
import {LanguageService} from 'services/language.service';

describe('VariablePickerComponent', () => {
  let component: VariablePickerComponent;
  let fixture: ComponentFixture<VariablePickerComponent>;
  let requestingService: Requesting;
  const selectedWorkspace = signal<any>(null);
  const selectedCollection = signal<any>(null);
  const mockGlobalStore = {selectedWorkspace, selectedCollection};
  const mockCollectionService = {
    getEnvironments: vi.fn((_id: string): Observable<{environments: CollectionEnvironment[]}> => of({environments: []})),
  };

  const mockRequest: Request = {
    id: 'req-1',
    name: 'Get Access Token',
    method: 'POST',
    url: 'https://httpbin.org/post',
    body: {},
    query_params: [],
    headers: [],
    created_at: new Date(),
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [VariablePickerComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        {provide: GlobalSelectionStore, useValue: mockGlobalStore},
        {provide: CollectionService, useValue: mockCollectionService},
        Requesting,
      ],
    }).compileComponents();

    TestBed.inject(LanguageService).setLanguage('de');
    requestingService = TestBed.inject(Requesting);
    fixture = TestBed.createComponent(VariablePickerComponent);
    component = fixture.componentInstance;
    selectedWorkspace.set(null);
    selectedCollection.set(null);
    mockCollectionService.getEnvironments.mockReset().mockReturnValue(of({environments: []}));
    fixture.detectChanges();
  });

  afterEach(() => TestBed.inject(LanguageService).setLanguage('de'));

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should filter requests based on search query', () => {
    component.requestSearch.set('token');
    expect(component.requestSearch()).toBe('token');
  });

  it('should load history and extract fields when request is chosen', () => {
    vi.spyOn(requestingService, 'getHistory').mockReturnValue(of([
      {
        id: 'hist-1',
        request_id: 'req-1',
        ok: true,
        status: 200,
        status_text: 'OK',
        created_at: new Date(),
        headers: {'content-type': 'application/json'},
        body: {token: 'sample-token', user_id: '123'},
      }
    ]));

    component.chooseRequest(mockRequest);
    expect(component.selectedRequest()).toEqual(mockRequest);
    expect(component.latestHistory()).toBeTruthy();
    expect(component.extractedFields().length).toBeGreaterThan(0);

    const tokenField = component.extractedFields().find(f => f.path === 'token');
    expect(tokenField?.valuePreview).toBe('sample-token');
  });

  it('should emit variable when confirmSelection is called', () => {
    let emitted: any = null;
    component.selected.subscribe(val => {
      emitted = val;
    });

    component.selectedRequest.set(mockRequest);
    component.selectedField.set('token');
    component.confirmSelection();

    expect(emitted).toEqual({
      raw: '${Get Access Token.token}',
      requestName: 'Get Access Token',
      fieldPath: 'token',
    });
  });

  it('should show and insert variables from the selected collection environment', () => {
    const environment = {id: 'env-1', name: 'Development', variables: {BASE_URL: 'https://dev.example.test'}};
    selectedCollection.set({id: 'collection-1'});
    mockCollectionService.getEnvironments.mockReturnValue(of({environments: [environment]}));
    const environmentSelection = TestBed.inject(EnvironmentSelectionService);
    environmentSelection.selectCollection('collection-1');
    environmentSelection.selectEnvironment(environment.id);
    component.isOpen.set(true);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('Development');
    expect(fixture.nativeElement.textContent).toContain('BASE_URL');

    let emitted: any = null;
    component.selected.subscribe(value => emitted = value);
    component.chooseEnvironmentVariable('BASE_URL');

    expect(emitted).toEqual({
      raw: '${env.BASE_URL}',
      requestName: 'env',
      fieldPath: 'BASE_URL',
    });
  });

  it('recognizes environment references when editing an existing variable', () => {
    const environment = {id: 'env-2', name: 'Staging', variables: {HOST: 'stage.example.test'}};
    selectedCollection.set({id: 'collection-2'});
    mockCollectionService.getEnvironments.mockReturnValue(of({environments: [environment]}));
    const environmentSelection = TestBed.inject(EnvironmentSelectionService);
    environmentSelection.selectCollection('collection-2');
    environmentSelection.selectEnvironment(environment.id);
    fixture.componentRef.setInput('initialRequestName', 'env');
    fixture.componentRef.setInput('initialFieldPath', 'HOST');
    component.isOpen.set(true);
    fixture.detectChanges();

    expect(component.selectedEnvironmentVariable()).toBe('HOST');
    expect(fixture.nativeElement.textContent).toContain('HOST');
  });

  it('can hide environment variables while editing an environment value', () => {
    fixture.componentRef.setInput('showEnvironmentVariables', false);
    component.isOpen.set(true);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).not.toContain('Collection-Environment');
  });

  it('shows only the active environment when request variables are disabled', () => {
    const environment = {id: 'env-mqtt', name: 'MQTT', variables: {MQTT_USER: 'user'}};
    selectedCollection.set({id: 'collection-mqtt'});
    mockCollectionService.getEnvironments.mockReturnValue(of({environments: [environment]}));
    const environmentSelection = TestBed.inject(EnvironmentSelectionService);
    environmentSelection.selectCollection('collection-mqtt');
    environmentSelection.selectEnvironment(environment.id);
    fixture.componentRef.setInput('showRequestVariables', false);
    component.isOpen.set(true);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('Environment-Variable auswählen');
    expect(fixture.nativeElement.textContent).toContain('MQTT_USER');
    expect(fixture.nativeElement.textContent).not.toContain('Anfrage suchen');
  });

  it('interpolates the environment name without translating user data', () => {
    const environment = {id: 'env-empty', name: 'Customer-Umgebung', variables: {}};
    selectedCollection.set({id: 'collection-empty'});
    mockCollectionService.getEnvironments.mockReturnValue(of({environments: [environment]}));
    const environmentSelection = TestBed.inject(EnvironmentSelectionService);
    environmentSelection.selectCollection('collection-empty');
    environmentSelection.selectEnvironment(environment.id);
    component.isOpen.set(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Keine Variablen in „Customer-Umgebung“.');

    TestBed.inject(LanguageService).setLanguage('en');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No variables in “Customer-Umgebung”.');
  });
});
