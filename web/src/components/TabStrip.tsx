import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';

/**
 * A row of tabs too long for the screen, such as a show's 37 seasons. It
 * scrolls sideways with arrow buttons at either end, with an ordinary mouse
 * wheel, and by swiping; the selected tab is scrolled into view when it changes.
 */
export function TabStrip({ children, selected, label }: { children: ReactNode; selected: unknown; label: string }) {
  const strip = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ before: false, after: false });

  useEffect(() => {
    const element = strip.current;
    if (!element) return;
    const update = () => {
      const before = element.scrollLeft > 1;
      const after = element.scrollLeft + element.clientWidth < element.scrollWidth - 1;
      setMore(current => (current.before === before && current.after === after ? current : { before, after }));
    };
    // A plain mouse wheel only scrolls up and down; while the strip can still move, it moves the strip.
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      const start = element.scrollLeft;
      element.scrollLeft += event.deltaMode === 1 ? event.deltaY * 32 : event.deltaY;
      if (element.scrollLeft !== start) event.preventDefault();
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    element.addEventListener('scroll', update, { passive: true });
    element.addEventListener('wheel', wheel, { passive: false });
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', update);
      element.removeEventListener('wheel', wheel);
    };
  }, []);

  useEffect(() => {
    const element = strip.current;
    const tab = element?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!element || !tab) return;
    // Sideways only: scrollIntoView would also scroll the page down to the tabs.
    if (tab.offsetLeft < element.scrollLeft || tab.offsetLeft + tab.offsetWidth > element.scrollLeft + element.clientWidth) {
      element.scrollTo({ left: tab.offsetLeft - (element.clientWidth - tab.offsetWidth) / 2 });
    }
  }, [selected]);

  const page = (direction: 1 | -1) => strip.current?.scrollBy({ left: direction * strip.current.clientWidth * 0.8, behavior: 'smooth' });

  return (
    <div className="tab-strip">
      {more.before && (
        <button type="button" className="tab-strip-arrow before" aria-label={`Scroll ${label} left`} tabIndex={-1} onClick={() => page(-1)}>
          <Icon name="back" />
        </button>
      )}
      <div className="tabs" role="tablist" aria-label={label} ref={strip}>
        {children}
      </div>
      {more.after && (
        <button type="button" className="tab-strip-arrow after" aria-label={`Scroll ${label} right`} tabIndex={-1} onClick={() => page(1)}>
          <Icon name="forward" />
        </button>
      )}
    </div>
  );
}
