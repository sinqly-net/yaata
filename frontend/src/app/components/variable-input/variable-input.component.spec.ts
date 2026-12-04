import {ComponentFixture, TestBed} from '@angular/core/testing';
import {VariableInputComponent} from './variable-input.component';
import {provideHttpClient} from '@angular/common/http';
import {provideHttpClientTesting} from '@angular/common/http/testing';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {By} from '@angular/platform-browser';
import {VariablePickerComponent} from 'components/variable-picker/variable-picker.component';
import {LanguageService} from 'services/language.service';

describe('VariableInputComponent', () => {
  let component: VariableInputComponent;
  let fixture: ComponentFixture<VariableInputComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [VariableInputComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        GlobalSelectionStore,
      ],
    }).compileComponents();

    TestBed.inject(LanguageService).setLanguage('de');
    fixture = TestBed.createComponent(VariableInputComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => TestBed.inject(LanguageService).setLanguage('de'));

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('should parse value into segments', () => {
    fixture.componentRef.setInput('value', 'Bearer ${Get Access Token.token} test');
    fixture.detectChanges();

    const segments = component.segments();
    expect(segments.length).toBe(3);
    expect(segments[0]).toEqual({ type: 'text', value: 'Bearer ' });
    expect(segments[1]).toEqual({
      type: 'variable',
      raw: '${Get Access Token.token}',
      requestName: 'Get Access Token',
      fieldPath: 'token',
    });
    expect(segments[2]).toEqual({ type: 'text', value: ' test' });
  });

  it('should remove variable and update value', () => {
    fixture.componentRef.setInput('value', 'Bearer ${Get Access Token.token}');
    fixture.detectChanges();

    component.removeVariable(1);
    expect(component.value()).toBe('Bearer ');
  });

  it('should toggle raw mode', () => {
    expect(component.isRawMode()).toBe(false);
    component.toggleRawMode();
    expect(component.isRawMode()).toBe(true);
  });

  it('should open edit modal on clicking variable chip', () => {
    fixture.componentRef.setInput('value', 'Bearer ${Get Access Token.token}');
    fixture.detectChanges();

    const varChip = fixture.nativeElement.querySelector('.inline-flex.items-center.gap-1');
    expect(varChip).toBeTruthy();
    expect(varChip.textContent).not.toContain('VAR');
    expect(varChip.textContent).toContain('Get Access Token');
    expect(varChip.textContent).toContain('token');

    varChip.click();
    fixture.detectChanges();

    expect(component.isPickerOpen()).toBe(true);
    expect(component.editingRequestName()).toBe('Get Access Token');
    expect(component.editingFieldPath()).toBe('token');
  });

  it('should remove variable when delete button clicked without opening edit modal', () => {
    fixture.componentRef.setInput('value', 'Bearer ${Get Access Token.token}');
    fixture.detectChanges();

    const deleteBtn = fixture.nativeElement.querySelector('button[title="Variable entfernen"]');
    expect(deleteBtn).toBeTruthy();

    deleteBtn.click();
    fixture.detectChanges();

    expect(component.value()).toBe('Bearer ');
    expect(component.isPickerOpen()).toBe(false);
  });

  it('can hide environment options in the request variable picker', () => {
    fixture.componentRef.setInput('showEnvironmentVariables', false);
    component.isPickerOpen.set(true);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).not.toContain('Collection-Environment');
  });

  it('replaces the full value when selecting an environment-only variable', () => {
    fixture.componentRef.setInput('environmentOnly', true);
    fixture.componentRef.setInput('value', '${env.OLD_USER}');

    component.onVariableSelected({raw: '${env.MQTT_USER}', requestName: 'env', fieldPath: 'MQTT_USER'});

    expect(component.value()).toBe('${env.MQTT_USER}');
    expect(component.isPickerOpen()).toBe(false);
  });

  it('configures the picker to show only environment variables in environment-only mode', () => {
    fixture.componentRef.setInput('environmentOnly', true);
    fixture.detectChanges();

    const picker = fixture.debugElement.query(By.directive(VariablePickerComponent)).componentInstance as VariablePickerComponent;

    expect(picker.showRequestVariables()).toBe(false);
  });

  it('updates the default placeholder but preserves an explicit placeholder', () => {
    const input = fixture.nativeElement.querySelector('input');
    expect(input.placeholder).toBe('Wert oder ${request.field}');
    TestBed.inject(LanguageService).setLanguage('en');
    fixture.detectChanges();
    expect(input.placeholder).toBe('Value or ${request.field}');
    fixture.componentRef.setInput('placeholder', 'Customer URL');
    fixture.detectChanges();
    TestBed.inject(LanguageService).setLanguage('de');
    fixture.detectChanges();
    expect(input.placeholder).toBe('Customer URL');
  });
});
