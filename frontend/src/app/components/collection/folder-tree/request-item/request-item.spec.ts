import { ComponentFixture, TestBed } from '@angular/core/testing';
import { RequestItem } from './request-item';
import { Request } from 'types/Request';
import { GlobalSelectionStore } from 'stores/global-selection-store';
import { CurrentRequestStore } from 'stores/current-request.store';
import { TreeContextMenuService } from 'services/tree-context-menu.service';
import { ComponentRef } from '@angular/core';
import {RequestMoveService} from 'services/request-move.service';

describe('RequestItem', () => {
  let component: RequestItem;
  let componentRef: ComponentRef<RequestItem>;
  let fixture: ComponentFixture<RequestItem>;
  let currentRequestStore: any;
  let contextMenuService: TreeContextMenuService;

  const mockRequest: Request = {
    id: 'req-1234',
    name: 'Get Users List',
    headers: [],
    query_params: [],
    url: 'https://api.example.com/users',
    body: {},
    method: 'GET',
    created_at: new Date(),
    updated_at: new Date(),
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [RequestItem],
      providers: [
        {
          provide: GlobalSelectionStore,
          useValue: {},
        },
        {
          provide: RequestMoveService,
          useValue: {isMoving: () => false, moveTreeItem: vi.fn()},
        },
      ],
    }).compileComponents();

    currentRequestStore = TestBed.inject(CurrentRequestStore);
    contextMenuService = TestBed.inject(TreeContextMenuService);
    fixture = TestBed.createComponent(RequestItem);
    component = fixture.componentInstance;
    componentRef = fixture.componentRef;
    componentRef.setInput('request', mockRequest);
    componentRef.setInput('folderId', 'folder-1');
    componentRef.setInput('margin_index', 0);
    fixture.detectChanges();
  });

  it('should render request name and method badge', () => {
    expect(component).toBeTruthy();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.textContent).toContain('GET');
    expect(compiled.textContent).toContain('Get Users List');
  });

  it('marks WebSocket requests with a protocol badge instead of an HTTP method', () => {
    componentRef.setInput('request', {...mockRequest, request_type: 'websocket'});
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.textContent).toContain('WS');
    expect(compiled.textContent).not.toContain('GET');
    expect(compiled.querySelector('[aria-label="WebSocket-Anfrage"]')).not.toBeNull();
  });

  it('marks MQTT requests with an accessible protocol badge instead of an HTTP method', () => {
    componentRef.setInput('request', {...mockRequest, request_type: 'mqtt'});
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.textContent).toContain('MQTT');
    expect(compiled.textContent).not.toContain('GET');
    expect(compiled.querySelector('[aria-label="MQTT-Anfrage"]')).not.toBeNull();
  });

  it('should expose the request row as a draggable source', () => {
    const button = fixture.nativeElement.querySelector('button') as HTMLButtonElement;

    expect(button.getAttribute('draggable')).toBe('true');
    expect(button.getAttribute('aria-grabbed')).toBe('false');
  });

  it('should call setRequest on CurrentRequestStore when clicked', () => {
    const spy = vi.spyOn(currentRequestStore, 'setRequest');
    const button = fixture.nativeElement.querySelector('button') as HTMLButtonElement;
    button.click();
    expect(spy).toHaveBeenCalledWith(mockRequest);
  });

  it('should call contextMenuService.openRequestMenu when right clicked', () => {
    const spy = vi.spyOn(contextMenuService, 'openRequestMenu');
    const mouseEvent = new MouseEvent('contextmenu');
    component.onContextMenu(mouseEvent);
    expect(spy).toHaveBeenCalledWith(mouseEvent, mockRequest);
  });
});
