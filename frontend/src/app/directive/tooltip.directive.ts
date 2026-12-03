import {
  AfterViewInit,
  Directive,
  ElementRef,
  HostListener, input,
  OnDestroy,
  output,
  TemplateRef,
  ViewContainerRef,
} from '@angular/core';

@Directive({
  selector: '[tooltip]',
  standalone: true,
})
export class TooltipDirective implements AfterViewInit, OnDestroy {
  tooltip = input.required<string>();
  tooltipTemplate = input<TemplateRef<any>>();
  tooltipClass = input<string>();
  tooltipPlacement = input<| 'top'
    | 'bottom'
    | 'right'
    | 'left'>();
  tooltipShowArrow = input<boolean>(true);
  tooltipTrigger = input<'hover' | 'click'>('hover');
  tooltipAppendToBody = input<boolean>(false);

  tooltipSwitchEvent = output<boolean>();

  show = false;
  id = '';
  srcElement: HTMLElement | undefined;
  tooltipElement: HTMLElement | undefined;
  tooltipContainer: HTMLElement | undefined;
  private isHovered = false;
  private isFocused = false;
  lastClasses = '';
  defaultClasses =
    'absolute z-10 invisible inline-block px-1.5 py-1.5 text-sm font-medium text-white transition-opacity duration-300 bg-gray-600 rounded shadow-sm opacity-0 tooltip dark:bg-gray-700';

  constructor(
    private element: ElementRef,
    private viewContainer: ViewContainerRef
  ) {
    this.id = this.generateID();
  }

  ngAfterViewInit(): void {
    const srcElement = this.element.nativeElement as HTMLElement;
    this.srcElement = srcElement;

    const _tooltipTemplate = this.tooltipTemplate();
    if (_tooltipTemplate) {
      const embeddedView = this.viewContainer.createEmbeddedView(
        _tooltipTemplate
      );
      const tooltipElement = embeddedView.rootNodes.find((node: Node) => node instanceof HTMLElement) as HTMLElement | undefined;
      if (!tooltipElement) return;

      tooltipElement.id = this.id;
      tooltipElement.setAttribute('role', 'tooltip');
      this.tooltipElement = tooltipElement;
      this.tooltipContainer = tooltipElement;
      this.applyTooltipClasses();
      if (this.tooltipAppendToBody()) {
        document.body.appendChild(tooltipElement);
      } else {
        srcElement.parentElement?.appendChild(tooltipElement);
      }
    } else {
      if (this.tooltip().length === 0) {
        return;
      }

      const tooltipContainer = document.createElement('div');
      const tooltipElement = document.createElement('div');
      tooltipElement.id = this.id;
      tooltipElement.setAttribute('role', 'tooltip');
      const tooltipText = document.createElement('span');
      tooltipText.id = `${this.id}-text`;
      tooltipText.textContent = this.tooltip();
      tooltipElement.appendChild(tooltipText);
      if (this.tooltipShowArrow()) {
        const arrow = document.createElement('div');
        arrow.className = 'custom-tooltip-arrow';
        tooltipElement.appendChild(arrow);
      }
      tooltipContainer.appendChild(tooltipElement);
      this.tooltipElement = tooltipElement;
      this.tooltipContainer = tooltipContainer;
      this.applyTooltipClasses();
      if (this.tooltipAppendToBody()) {
        document.body.appendChild(tooltipContainer);
      } else {
        srcElement.parentElement?.appendChild(tooltipContainer);
      }
    }
  }

  ngOnDestroy(): void {
    this.tooltipContainer?.remove();
  }

  @HostListener('mouseenter')
  showTooltip(): void {
    this.isHovered = true;
    if (this.tooltipTrigger() === 'hover') this.updateVisibility(true);
  }

  @HostListener('mouseleave')
  hideTooltip(): void {
    this.isHovered = false;
    if (this.tooltipTrigger() === 'hover') this.updateVisibility(this.isFocused);
  }

  @HostListener('focus')
  showTooltipOnFocus(): void {
    this.isFocused = true;
    if (this.tooltipTrigger() === 'hover') this.updateVisibility(true);
  }

  @HostListener('blur')
  hideTooltipOnBlur(): void {
    this.isFocused = false;
    if (this.tooltipTrigger() === 'hover') this.updateVisibility(this.isHovered);
  }

  @HostListener('click')
  toggleClickTooltip(): void {
    if (this.tooltipTrigger() === 'click') this.updateVisibility(!this.show);
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    if (this.tooltipTrigger() === 'click' && this.show && !this.element.nativeElement.contains(event.target)) {
      this.updateVisibility(false);
    }
  }

  @HostListener('window:resize')
  @HostListener('window:scroll')
  repositionTooltip(): void {
    if (this.show) this.positionTooltip();
  }

  checkTooltipChanged() {
    const tooltipSpanElement = this.tooltipElement?.querySelector('span');
    if (tooltipSpanElement) {
      const same = tooltipSpanElement?.textContent === this.tooltip();
      if (!same && this.tooltip().length > 0)
        tooltipSpanElement.textContent = this.tooltip();
    }
  }

  checkClassesChanged() {
    if (this.tooltipElement) this.tooltipElement.className = this.getClasses();
  }

  private applyTooltipClasses(): void {
    if (!this.tooltipElement) return;
    this.tooltipElement.className = `${this.getClasses()} invisible opacity-0`;
    this.tooltipElement.style.position = 'fixed';
    this.tooltipElement.style.pointerEvents = 'none';
    this.tooltipElement.style.zIndex = '1000';
  }

  private getClasses(): string {
    const tooltipClass = this.tooltipClass();
    const classes = `${tooltipClass ? tooltipClass : ''} ${this.defaultClasses}`;
    this.lastClasses = classes;
    return classes;
  }

  private updateVisibility(visible: boolean): void {
    if (!this.tooltipElement || this.show === visible) return;

    this.checkTooltipChanged();
    this.checkClassesChanged();
    this.show = visible;
    this.tooltipElement.classList.toggle('invisible', !visible);
    this.tooltipElement.classList.toggle('opacity-0', !visible);
    this.tooltipElement.classList.toggle('visible', visible);
    this.tooltipElement.classList.toggle('opacity-100', visible);
    if (visible) {
      this.srcElement?.setAttribute('aria-describedby', this.id);
      this.positionTooltip();
    } else {
      this.srcElement?.removeAttribute('aria-describedby');
    }
    this.tooltipSwitchEvent.emit(visible);
  }

  private positionTooltip(): void {
    if (!this.srcElement || !this.tooltipElement) return;

    const sourceRect = this.srcElement.getBoundingClientRect();
    const tooltipRect = this.tooltipElement.getBoundingClientRect();
    const gap = 8;
    const margin = 8;
    let placement = this.tooltipPlacement() ?? 'top';
    let left = sourceRect.left + sourceRect.width / 2 - tooltipRect.width / 2;
    let top = sourceRect.top - tooltipRect.height - gap;

    if (placement === 'right') {
      left = sourceRect.right + gap;
      top = sourceRect.top + sourceRect.height / 2 - tooltipRect.height / 2;
      if (left + tooltipRect.width > window.innerWidth - margin) {
        placement = 'left';
        left = sourceRect.left - tooltipRect.width - gap;
      }
    } else if (placement === 'left') {
      left = sourceRect.left - tooltipRect.width - gap;
      top = sourceRect.top + sourceRect.height / 2 - tooltipRect.height / 2;
      if (left < margin) {
        placement = 'right';
        left = sourceRect.right + gap;
      }
    } else if (placement === 'bottom') {
      top = sourceRect.bottom + gap;
    }

    left = Math.max(margin, Math.min(left, window.innerWidth - tooltipRect.width - margin));
    top = Math.max(margin, Math.min(top, window.innerHeight - tooltipRect.height - margin));
    this.tooltipElement.style.left = `${left}px`;
    this.tooltipElement.style.top = `${top}px`;
    this.tooltipElement.setAttribute('data-popper-placement', placement);

    const arrow = this.tooltipElement.querySelector<HTMLElement>('.custom-tooltip-arrow');
    if (!arrow) return;

    const arrowPadding = 8;
    const arrowSize = 6;
    const backgroundColor = getComputedStyle(this.tooltipElement).backgroundColor;
    this.tooltipElement.style.setProperty('--tooltip-arrow-color', backgroundColor);
    if (placement === 'top' || placement === 'bottom') {
      const offset = sourceRect.left + sourceRect.width / 2 - left;
      const inset = Math.min(arrowPadding + arrowSize, tooltipRect.width / 2);
      arrow.style.left = `${Math.max(inset, Math.min(offset, tooltipRect.width - inset))}px`;
      arrow.style.top = '';
    } else {
      const offset = sourceRect.top + sourceRect.height / 2 - top;
      const inset = Math.min(arrowPadding + arrowSize, tooltipRect.height / 2);
      arrow.style.top = `${Math.max(inset, Math.min(offset, tooltipRect.height - inset))}px`;
      arrow.style.left = '';
    }
  }

  generateID(): string {
    const generatedID = (Math.random() + 1).toString(36).substring(7);
    const exists = document.getElementById(generatedID);
    if (exists) return this.generateID();
    return generatedID;
  }
}
