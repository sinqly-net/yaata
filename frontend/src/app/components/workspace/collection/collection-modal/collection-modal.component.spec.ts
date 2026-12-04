import {ComponentFixture, TestBed} from '@angular/core/testing';
import {signal} from '@angular/core';
import {Router} from '@angular/router';
import {of, Subject, throwError} from 'rxjs';
import {CollectionModalComponent} from './collection-modal.component';
import {CollectionService} from 'services/collection.service';
import {GlobalSelectionStore} from 'stores/global-selection-store';

describe('CollectionModalComponent', () => {
  let fixture: ComponentFixture<CollectionModalComponent>;
  let component: CollectionModalComponent;
  const service = {createCollection: vi.fn()};
  const store = {selectedWorkspace: signal({workspace: {id: 'ws-1'}}), addCollection: vi.fn()};
  const router = {navigate: vi.fn()};
  const collection = {id: 'col-1', name: 'API', folders: []};

  beforeEach(async () => {
    service.createCollection.mockReset();
    store.addCollection.mockReset();
    store.selectedWorkspace.set({workspace: {id: 'ws-1'}});
    router.navigate.mockReset();
    await TestBed.configureTestingModule({
      imports: [CollectionModalComponent],
      providers: [
        {provide: CollectionService, useValue: service},
        {provide: GlobalSelectionStore, useValue: store},
        {provide: Router, useValue: router},
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(CollectionModalComponent);
    component = fixture.componentInstance;
    component.openCreate('ws-1');
    fixture.detectChanges();
  });

  it('creates a trimmed collection and selects it', () => {
    service.createCollection.mockReturnValue(of(collection));
    component.nameInput.set('  API  ');
    component.save();
    expect(service.createCollection).toHaveBeenCalledWith('ws-1', 'API');
    expect(store.addCollection).toHaveBeenCalledWith('ws-1', collection);
    expect(router.navigate).toHaveBeenCalledWith(['workspace', 'ws-1', 'collection', 'col-1']);
    expect(component.isOpen()).toBe(false);
  });

  it('rejects empty names and displays server errors', () => {
    component.nameInput.set('   ');
    component.save();
    expect(service.createCollection).not.toHaveBeenCalled();
    expect(component.errorKey()).toBe('workspace.collection.errors.nameRequired');
    service.createCollection.mockReturnValue(throwError(() => ({error: {detail: 'Kein Zugriff'}})));
    component.nameInput.set('API');
    component.save();
    expect(component.errorMessage()).toBe('Kein Zugriff');
    expect(component.isOpen()).toBe(true);
    expect(component.isLoading()).toBe(false);
  });

  it('submits the name entered in the form', async () => {
    service.createCollection.mockReturnValue(of(collection));
    const input = fixture.nativeElement.querySelector('#collection-name') as HTMLInputElement;
    input.value = 'API';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    fixture.nativeElement.querySelector('form').dispatchEvent(new Event('submit', {bubbles: true, cancelable: true}));
    expect(service.createCollection).toHaveBeenCalledWith('ws-1', 'API');
  });

  it('prevents duplicate submissions and does not change a newly selected workspace', () => {
    const result = new Subject<any>();
    service.createCollection.mockReturnValue(result);
    component.nameInput.set('API');
    component.save();
    component.save();
    component.close();
    expect(component.isOpen()).toBe(true);
    expect(service.createCollection).toHaveBeenCalledOnce();
    store.selectedWorkspace.set({workspace: {id: 'ws-2'}});
    result.next(collection);
    expect(store.addCollection).toHaveBeenCalledWith('ws-1', collection);
    expect(router.navigate).not.toHaveBeenCalled();
  });
});