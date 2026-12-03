import {Component, signal} from '@angular/core';
import {ComponentFixture, TestBed} from '@angular/core/testing';
import {By} from '@angular/platform-browser';
import {TooltipDirective} from './tooltip.directive';

@Component({
  standalone: true,
  imports: [TooltipDirective],
  template: '<button [tooltip]="text()" [tooltipPlacement]="placement()" [tooltipShowArrow]="showArrow()"></button>',
})
class TooltipHost {
  text = signal('Tooltip text');
  placement = signal<'top' | 'bottom' | 'left' | 'right'>('top');
  showArrow = signal(true);
}

describe('TooltipDirective', () => {
  let fixture: ComponentFixture<TooltipHost>;
  let host: TooltipHost;
  let directive: TooltipDirective;
  let tooltip: HTMLElement;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TooltipHost],
    }).compileComponents();

    fixture = TestBed.createComponent(TooltipHost);
    host = fixture.componentInstance;
  });

  function initializeTooltip(): void {
    fixture.detectChanges();
    directive = fixture.debugElement.query(By.directive(TooltipDirective)).injector.get(TooltipDirective);
    tooltip = document.getElementById(directive.id)!;
  }

  it('should render a custom triangle without a Popper arrow element', () => {
    initializeTooltip();
    const arrow = tooltip.querySelector<HTMLElement>('.custom-tooltip-arrow')!;

    expect(arrow).toBeTruthy();
    expect(arrow.hasAttribute('data-popper-arrow')).toBe(false);

    fixture.nativeElement.querySelector('button').dispatchEvent(new MouseEvent('mouseenter'));
    expect(tooltip.style.getPropertyValue('--tooltip-arrow-color')).toBeTruthy();
  });

  it.each(['top', 'bottom', 'left', 'right'] as const)('should position the tooltip arrow for %s placement', placement => {
    host.placement.set(placement);
    initializeTooltip();

    const button = fixture.nativeElement.querySelector('button') as HTMLButtonElement;
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue({
      x: 150,
      y: 120,
      left: 150,
      top: 120,
      right: 170,
      bottom: 140,
      width: 20,
      height: 20,
      toJSON: () => ({}),
    } as DOMRect);
    vi.spyOn(tooltip, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 80,
      bottom: 32,
      width: 80,
      height: 32,
      toJSON: () => ({}),
    } as DOMRect);

    button.dispatchEvent(new MouseEvent('mouseenter'));

    expect(tooltip.getAttribute('data-popper-placement')).toBe(placement);
    const arrow = tooltip.querySelector<HTMLElement>('.custom-tooltip-arrow')!;
    if (placement === 'top' || placement === 'bottom') {
      expect(arrow.style.left).toBe('40px');
      expect(arrow.style.top).toBe('');
    } else {
      expect(arrow.style.top).toBe('16px');
      expect(arrow.style.left).toBe('');
    }
  });

  it('should update the arrow placement when the tooltip flips to the other side', () => {
    host.placement.set('right');
    initializeTooltip();

    const button = fixture.nativeElement.querySelector('button') as HTMLButtonElement;
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue({
      x: 950,
      y: 120,
      left: 950,
      top: 120,
      right: 970,
      bottom: 140,
      width: 20,
      height: 20,
      toJSON: () => ({}),
    } as DOMRect);
    vi.spyOn(tooltip, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 80,
      bottom: 32,
      width: 80,
      height: 32,
      toJSON: () => ({}),
    } as DOMRect);

    button.dispatchEvent(new MouseEvent('mouseenter'));

    expect(tooltip.getAttribute('data-popper-placement')).toBe('left');
    expect(tooltip.querySelector<HTMLElement>('.custom-tooltip-arrow')?.style.top).toBe('16px');
  });

  it('should keep the arrow within the tooltip when it is shifted at the viewport edge', () => {
    initializeTooltip();

    const button = fixture.nativeElement.querySelector('button') as HTMLButtonElement;
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue({
      x: 2,
      y: 120,
      left: 2,
      top: 120,
      right: 22,
      bottom: 140,
      width: 20,
      height: 20,
      toJSON: () => ({}),
    } as DOMRect);
    vi.spyOn(tooltip, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 80,
      bottom: 32,
      width: 80,
      height: 32,
      toJSON: () => ({}),
    } as DOMRect);

    button.dispatchEvent(new MouseEvent('mouseenter'));

    expect(tooltip.style.left).toBe('8px');
    expect(tooltip.querySelector<HTMLElement>('.custom-tooltip-arrow')?.style.left).toBe('14px');
  });

  it('should omit the arrow when it is disabled', () => {
    host.showArrow.set(false);
    initializeTooltip();

    expect(tooltip.querySelector('.custom-tooltip-arrow')).toBeNull();
  });
});