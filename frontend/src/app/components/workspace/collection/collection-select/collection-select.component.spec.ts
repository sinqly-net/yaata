import {ComponentFixture, TestBed} from '@angular/core/testing';
import {signal} from '@angular/core';
import {By} from '@angular/platform-browser';
import {Router} from '@angular/router';
import {CollectionSelectComponent} from './collection-select.component';
import {GlobalSelectionStore} from 'stores/global-selection-store';
import {TooltipDirective} from 'directive/tooltip.directive';

describe('CollectionSelectComponent', () => {
  let component: CollectionSelectComponent;
  let fixture: ComponentFixture<CollectionSelectComponent>;

  const firstCollection = {
    id: 'col-1',
    name: 'Users',
    folders: [
      {id: 'folder-1', name: 'Root', folders: [{id: 'nested', name: 'Nested'}]},
      {id: 'folder-2', name: 'Another root', folders: []},
    ],
  };
  const secondCollection = {
    id: 'col-2',
    name: 'Orders',
    folders: [{id: 'folder-3', name: 'Order root', folders: []}],
  };
  const workspaceAccess = {
    id: 'access-1',
    workspace: {
      id: 'ws-1',
      name: 'Test Workspace',
      collections: [firstCollection, secondCollection],
    },
  };
  const selectedWorkspace = signal(workspaceAccess);
  const selectedCollection = signal(firstCollection);
  const mockGlobalStore = {
    selectedWorkspace,
    selectedCollection,
    selectCollection: vi.fn((id: string) => [firstCollection, secondCollection].find(collection => collection.id === id)),
  };
  const mockRouter = {navigate: vi.fn()};

  beforeEach(async () => {
    selectedWorkspace.set(workspaceAccess);
    selectedCollection.set(firstCollection);
    mockGlobalStore.selectCollection.mockClear();
    mockRouter.navigate.mockClear();

    await TestBed.configureTestingModule({
      imports: [CollectionSelectComponent],
      providers: [
        {provide: GlobalSelectionStore, useValue: mockGlobalStore},
        {provide: Router, useValue: mockRouter},
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(CollectionSelectComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should render collection icons, names, and only the number of top-level folders', () => {
    const trigger = fixture.nativeElement.querySelector('button') as HTMLButtonElement;
    expect(trigger.textContent).toContain('Users');
    expect(trigger.textContent).toContain('2');
    expect(trigger.textContent).not.toContain('Ordner');
    expect(trigger.querySelector('svg')).toBeTruthy();

    trigger.click();
    fixture.detectChanges();
    const options: HTMLElement[] = fixture.nativeElement.querySelectorAll('[role="option"]');
    expect(options).toHaveLength(2);
    expect(options[0].textContent).toContain('Users');
    expect(options[0].textContent).toContain('2');
    expect(options[0].textContent).not.toContain('Ordner');
    expect(options[0].querySelector('svg')).toBeTruthy();
  });

  it('should show a compact icon-only create button with a hover and focus tooltip', () => {
    const create = fixture.nativeElement.querySelector('[aria-label="Neue Collection erstellen"]') as HTMLButtonElement;
    const selection = fixture.nativeElement.querySelector('[aria-label="Collection auswählen"]') as HTMLButtonElement;
    const tooltipDirective = fixture.debugElement.query(By.directive(TooltipDirective)).injector.get(TooltipDirective);
    const tooltip = document.getElementById(tooltipDirective.id)!;

    expect(create.textContent.trim()).toBe('');
    expect(create.className).toContain('w-8');
    expect(selection.className).toContain('flex-1');
    expect(tooltipDirective.tooltip()).toBe('Neue Collection erstellen');
    expect(tooltipDirective.tooltipPlacement()).toBe('right');
    expect(tooltipDirective.tooltipAppendToBody()).toBe(true);
    expect(tooltip.classList).toContain('invisible');

    create.dispatchEvent(new MouseEvent('mouseenter'));
    expect(tooltip.classList).not.toContain('invisible');
    create.dispatchEvent(new MouseEvent('mouseleave'));
    expect(tooltip.classList).toContain('invisible');

    create.focus();
    expect(tooltip.classList).not.toContain('invisible');
    create.blur();
  });

  it('should navigate to the selected collection using the keyboard', () => {
    const trigger = fixture.nativeElement.querySelector('button') as HTMLButtonElement;
    trigger.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}));
    fixture.detectChanges();
    expect(component.isOpen()).toBe(true);

    trigger.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowDown', bubbles: true}));
    fixture.detectChanges();
    expect(component.focusedIndex()).toBe(1);

    trigger.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}));
    fixture.detectChanges();
    expect(mockGlobalStore.selectCollection).toHaveBeenCalledWith('col-2');
    expect(mockRouter.navigate).toHaveBeenCalledWith(['workspace', 'ws-1', 'collection', 'col-2']);
    expect(component.isOpen()).toBe(false);
  });

  it('should close on Escape, Tab, and outside click', () => {
    component.toggleDropdown();
    fixture.detectChanges();
    const root = fixture.nativeElement.querySelector('[aria-label="Collection auswählen"]') as HTMLButtonElement;

    root.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
    expect(component.isOpen()).toBe(false);

    component.toggleDropdown();
    root.dispatchEvent(new KeyboardEvent('keydown', {key: 'Tab', bubbles: true}));
    expect(component.isOpen()).toBe(false);

    component.toggleDropdown();
    document.dispatchEvent(new MouseEvent('click', {bubbles: true}));
    expect(component.isOpen()).toBe(false);
  });

  it('should handle workspaces with no collections', () => {
    selectedWorkspace.set({...workspaceAccess, workspace: {...workspaceAccess.workspace, collections: []}});
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('Keine Collections');
    expect(fixture.nativeElement.querySelector('[role="listbox"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[aria-label="Collection auswählen"]').disabled).toBe(true);
    const create = fixture.nativeElement.querySelector('[aria-label="Neue Collection erstellen"]') as HTMLButtonElement;
    const listener = vi.fn();
    component.createCollection.subscribe(listener);
    expect(create.disabled).toBe(false);
    create.click();
    expect(listener).toHaveBeenCalledOnce();
  });

  it('should close the dropdown when opening creation without intercepting its keyboard input', () => {
    const create = fixture.nativeElement.querySelector('[aria-label="Neue Collection erstellen"]') as HTMLButtonElement;
    const listener = vi.fn();
    component.createCollection.subscribe(listener);
    component.toggleDropdown();
    fixture.detectChanges();
    const keydown = new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true});
    create.dispatchEvent(keydown);
    expect(keydown.defaultPrevented).toBe(false);
    create.click();
    expect(component.isOpen()).toBe(false);
    expect(listener).toHaveBeenCalledOnce();
  });
});