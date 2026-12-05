import { ComponentFixture, TestBed } from '@angular/core/testing';
import {By} from '@angular/platform-browser';
import { WorkspaceSelection } from './workspace-selection';
import { GlobalSelectionStore } from 'stores/global-selection-store';
import {TooltipDirective} from 'directive/tooltip.directive';
import { signal } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import {LanguageService} from 'services/language.service';
import {translations} from 'i18n/translations';
import {Auth} from 'services/auth';

describe('WorkspaceSelection', () => {
  let component: WorkspaceSelection;
  let fixture: ComponentFixture<WorkspaceSelection>;
  let mockAuth: {currentUser: {name: string; email: string; language: string}; updateLanguage: ReturnType<typeof vi.fn>};

  const mockGlobalStore = {
    permittedWorkspaces: signal([
      {
        id: 'access-1',
        permissions: 'write',
        workspace: {
          id: 'ws-1',
          name: 'Default Workspace',
          created_at: new Date(),
          updated_at: new Date()
        }
      }
    ]),
    selectedWorkspace: signal({
      id: 'access-1',
      permissions: 'write',
      workspace: {
        id: 'ws-1',
        name: 'Default Workspace',
        created_at: new Date(),
        updated_at: new Date()
      }
    }),
    selectWorkspace: vi.fn()
  };

  beforeEach(async () => {
    mockAuth = {
      currentUser: {name: 'Test User', email: 'user@example.test', language: 'de'},
      updateLanguage: vi.fn(),
    };
    await TestBed.configureTestingModule({
      imports: [WorkspaceSelection],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: GlobalSelectionStore, useValue: mockGlobalStore },
        { provide: Auth, useValue: mockAuth },
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(WorkspaceSelection);
    component = fixture.componentInstance;
    TestBed.inject(LanguageService).setLanguage('de');
    fixture.detectChanges();
  });

  it('should create WorkspaceSelection', () => {
    expect(component).toBeTruthy();
  });

  it('opens profile settings and applies language only after the profile is saved', async () => {
    const service = TestBed.inject(LanguageService);
    expect(fixture.nativeElement.querySelector('select')).toBeNull();
    const profileButton = fixture.nativeElement.querySelector('[aria-label="Profil und Einstellungen"]') as HTMLButtonElement;
    expect(profileButton).toBeTruthy();
    profileButton.click();
    fixture.detectChanges();

    const select = fixture.nativeElement.querySelector('#profile-language') as HTMLSelectElement;
    expect(Array.from(select.options).map(option => ({code: option.value, label: option.textContent})))
      .toEqual(service.availableLanguages.map(language => ({code: language.code, label: language.label})));
    expect(select.value).toBe('de');
    select.value = 'en';
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(service.currentLanguage()).toBe('de');
    mockAuth.updateLanguage.mockImplementation(async (language: string) => {
      service.setLanguage(language);
      mockAuth.currentUser.language = language;
      return mockAuth.currentUser;
    });
    const saveButton = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
      .find(button => button.textContent?.includes('Einstellungen speichern'))!;
    saveButton.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(mockAuth.updateLanguage).toHaveBeenCalledWith('en');
    expect(service.currentLanguage()).toBe('en');
    expect(fixture.nativeElement.querySelector('[role="dialog"]')).toBeNull();
  });

  it('selects and saves the language loaded from the user profile when opening profile settings', async () => {
    const service = TestBed.inject(LanguageService);
    mockAuth.currentUser.language = 'en';
    service.setLanguage('en');

    fixture.nativeElement.querySelector('[aria-label="Profil und Einstellungen"]').click();
    fixture.detectChanges();

    const select = fixture.nativeElement.querySelector('#profile-language') as HTMLSelectElement;
    expect(select.value).toBe('en');
    expect(Array.from(select.selectedOptions).map(option => option.value)).toEqual(['en']);

    select.value = 'de';
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    (fixture.nativeElement.querySelectorAll('[role="dialog"] button') as NodeListOf<HTMLButtonElement>)[1].click();
    fixture.detectChanges();
    component.profileModal()?.open();
    fixture.detectChanges();

    const reopenedSelect = fixture.nativeElement.querySelector('#profile-language') as HTMLSelectElement;
    expect(reopenedSelect.value).toBe('en');

    mockAuth.updateLanguage.mockResolvedValue(mockAuth.currentUser);
    (fixture.nativeElement.querySelectorAll('[role="dialog"] button') as NodeListOf<HTMLButtonElement>)[2].click();
    await fixture.whenStable();

    expect(mockAuth.updateLanguage).toHaveBeenCalledWith('en');
  });

  it('keeps the existing language and displays an error when profile settings fail to save', async () => {
    const service = TestBed.inject(LanguageService);
    mockAuth.updateLanguage.mockRejectedValue(new Error('save failed'));
    fixture.nativeElement.querySelector('[aria-label="Profil und Einstellungen"]').click();
    fixture.detectChanges();
    const select = fixture.nativeElement.querySelector('#profile-language') as HTMLSelectElement;
    select.value = 'en';
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    const saveButton = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
      .find(button => button.textContent?.includes('Einstellungen speichern'))!;
    saveButton.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(service.currentLanguage()).toBe('de');
    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain('Einstellungen konnten nicht gespeichert werden');
    expect(fixture.nativeElement.querySelector('[role="dialog"]')).toBeTruthy();
  });

  it('uses the same translation keys in both languages', () => {
    const keys = (value: object, prefix = ''): string[] => Object.entries(value).flatMap(([key, child]) =>
      typeof child === 'string' ? [prefix + key] : keys(child, `${prefix}${key}.`));
    expect(keys(translations.de.workspace).sort()).toEqual(keys(translations.en.workspace).sort());
  });

  it('should delegate openCreate to modal', () => {
    const modal = component.modal();
    expect(modal).toBeTruthy();
    const openCreateSpy = vi.spyOn(modal!, 'openCreate');

    component.openCreate();
    expect(openCreateSpy).toHaveBeenCalled();
  });

  it('should only show workspace selection actions in the sidebar', () => {
    const workspaceButtons = fixture.nativeElement.querySelectorAll('app-workspace-selection-item button');
    expect(workspaceButtons).toHaveLength(1);
    expect(fixture.nativeElement.textContent).not.toContain('Workspace bearbeiten');
    expect(fixture.nativeElement.textContent).not.toContain('Workspace teilen');
  });

  it('should append workspace tooltips to the body above the folder structure', () => {
    const workspaceButton = fixture.debugElement.query(By.css('app-workspace-selection-item button'));
    const tooltipDirective = workspaceButton.injector.get(TooltipDirective);
    expect(tooltipDirective.tooltip()).toBe('Default Workspace');
    expect(tooltipDirective.tooltipAppendToBody()).toBe(true);
    const tooltip = document.getElementById(tooltipDirective.id);
    expect(tooltip?.parentElement?.parentElement).toBe(document.body);
    expect(tooltip?.className).toContain('!z-[100]');
  });

  it('should show workspace tooltips on hover and focus and hide them afterward', () => {
    const workspaceButton = fixture.debugElement.query(By.css('app-workspace-selection-item button'));
    const tooltipDirective = workspaceButton.injector.get(TooltipDirective);
    const tooltip = document.getElementById(tooltipDirective.id)!;

    workspaceButton.nativeElement.dispatchEvent(new MouseEvent('mouseenter'));
    expect(tooltip.classList.contains('invisible')).toBe(false);
    expect(tooltip.classList.contains('opacity-0')).toBe(false);

    workspaceButton.nativeElement.dispatchEvent(new MouseEvent('mouseleave'));
    expect(tooltip.classList.contains('invisible')).toBe(true);

    workspaceButton.nativeElement.dispatchEvent(new FocusEvent('focus'));
    expect(tooltip.classList.contains('invisible')).toBe(false);

    workspaceButton.nativeElement.dispatchEvent(new FocusEvent('blur'));
    expect(tooltip.classList.contains('invisible')).toBe(true);
  });

  it('should create, update and remove tooltips as workspaces change', () => {
    mockGlobalStore.permittedWorkspaces.set([
      ...mockGlobalStore.permittedWorkspaces(),
      {
        id: 'access-2',
        permissions: 'write',
        workspace: {
          id: 'ws-2',
          name: 'Second Workspace',
          created_at: new Date(),
          updated_at: new Date()
        }
      }
    ]);
    fixture.detectChanges();

    const workspaceButtons = fixture.debugElement.queryAll(By.css('app-workspace-selection-item button'));
    const secondTooltipDirective = workspaceButtons[1].injector.get(TooltipDirective);
    const secondTooltip = document.getElementById(secondTooltipDirective.id)!;
    expect(secondTooltip).toBeTruthy();

    mockGlobalStore.permittedWorkspaces.update(workspaces =>
      workspaces.map(workspace => workspace.id === 'access-2'
        ? {...workspace, workspace: {...workspace.workspace, name: 'Renamed Workspace'}}
        : workspace)
    );
    fixture.detectChanges();
    workspaceButtons[1].nativeElement.dispatchEvent(new MouseEvent('mouseenter'));
    expect(secondTooltip.textContent).toContain('Renamed Workspace');

    mockGlobalStore.permittedWorkspaces.set([]);
    fixture.detectChanges();
    expect(document.getElementById(secondTooltipDirective.id)).toBeNull();
  });
});
