import {ComponentFixture, TestBed} from '@angular/core/testing';
import {signal} from '@angular/core';
import {of, throwError} from 'rxjs';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {CollectionService} from 'services/collection.service';
import {EnvironmentSelectionService} from 'services/environment-selection.service';
import {CollectionEnvironmentModalComponent} from './collection-environment-modal.component';
import {VariableInputComponent} from 'components/variable-input/variable-input.component';
import {By} from '@angular/platform-browser';
import {provideHttpClient} from '@angular/common/http';
import {provideHttpClientTesting} from '@angular/common/http/testing';
import {LanguageService} from 'services/language.service';

describe('CollectionEnvironmentModalComponent', () => {
  let fixture: ComponentFixture<CollectionEnvironmentModalComponent>;
  let component: CollectionEnvironmentModalComponent;
  const selectedCollection = signal<any>({id: 'collection-1', environments: []});
  const mockGlobalStore = {
    selectedCollection,
  };
  const mockCollectionService = {
    getEnvironments: vi.fn(),
    updateEnvironments: vi.fn(),
  };
  const mockEnvironmentSelection = {
    setEnvironments: vi.fn(),
  };

  beforeEach(async () => {
    selectedCollection.set({id: 'collection-1', environments: []});
    mockEnvironmentSelection.setEnvironments.mockReset();
    mockCollectionService.getEnvironments.mockReset().mockReturnValue(of({environments: []}));
    mockCollectionService.updateEnvironments.mockReset();
    await TestBed.configureTestingModule({
      imports: [CollectionEnvironmentModalComponent],
      providers: [
        {provide: GlobalSelectionStore, useValue: mockGlobalStore},
        {provide: CollectionService, useValue: mockCollectionService},
        {provide: EnvironmentSelectionService, useValue: mockEnvironmentSelection},
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(CollectionEnvironmentModalComponent);
    component = fixture.componentInstance;
    TestBed.inject(LanguageService).setLanguage('de');
    fixture.detectChanges();
  });

  it('creates and saves an environment with its variables', () => {
    mockCollectionService.updateEnvironments.mockImplementation((_collectionId: string, environments: unknown[]) => of({environments}));
    component.open();
    component.addEnvironment();
    component.updateEnvironmentName(0, 'Development');
    component.addVariable(0);
    component.updateVariable(0, 0, 'key', 'BASE_URL');
    component.updateVariable(0, 0, 'value', 'https://dev.example.test');

    component.save();

    expect(mockCollectionService.updateEnvironments).toHaveBeenCalledWith('collection-1', [
      expect.objectContaining({
        name: 'Development',
        variables: {BASE_URL: 'https://dev.example.test'},
      }),
    ]);
    expect(mockEnvironmentSelection.setEnvironments).toHaveBeenCalledWith(
      'collection-1',
      expect.arrayContaining([expect.objectContaining({name: 'Development'})]),
    );
    expect(component.isOpen()).toBe(false);
  });

  it('shows backend save errors and keeps the editor open', () => {
    mockCollectionService.updateEnvironments.mockReturnValue(throwError(() => ({error: {detail: 'Not authorized'}})));
    component.open();
    component.addEnvironment();

    component.save();

    expect(component.errorMessage()).toBe('Not authorized');
    expect(component.isOpen()).toBe(true);
  });

  it('translates validation errors and interpolates variable names after a language change', () => {
    component.open();
    component.addEnvironment();
    component.addVariable(0);
    component.updateVariable(0, 0, 'key', 'bad key');
    component.save();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain('Ungültiger oder doppelter Variablenname: bad key');
    TestBed.inject(LanguageService).setLanguage('en');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain('Invalid or duplicate variable name: bad key');
    component.updateVariable(0, 0, 'key', '');
    component.save();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain('(empty)');
  });

  it('does not allow saving an empty list when loading environments failed', () => {
    mockCollectionService.getEnvironments.mockReturnValue(throwError(() => ({error: {detail: 'Offline'}})));
    component.open();

    component.save();

    expect(component.errorMessage()).toBe('Offline');
    expect(component.hasLoadedEnvironments()).toBe(false);
    expect(mockCollectionService.updateEnvironments).not.toHaveBeenCalled();
  });

  it('lets environment values insert request variables', () => {
    mockCollectionService.getEnvironments.mockReturnValue(of({
      environments: [{id: 'env-1', name: 'Development', variables: {TOKEN: ''}}],
    }));
    component.open();
    fixture.detectChanges();

    const variableInput = fixture.debugElement.query(By.directive(VariableInputComponent)).componentInstance as VariableInputComponent;
    variableInput.onVariableSelected({raw: '${Get Token.token}', requestName: 'Get Token', fieldPath: 'token'});
    fixture.detectChanges();

    expect(component.environments()[0].variables[0].value).toBe('${Get Token.token}');
    expect(fixture.nativeElement.textContent).not.toContain('Klick fügt');
  });
});