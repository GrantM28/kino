/**
 * A title's description. A long one stops at about seven lines and scrolls in
 * its own box, so it never pushes the poster or cover down the page. A fade at
 * the bottom shows there is more, and the box can be scrolled from the
 * keyboard once it has focus.
 */
import { useEffect, useRef, useState } from 'react';

export function Overview({ text }: { text: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  const [atEnd, setAtEnd] = useState(false);

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = () => {
      setScrolls(element.scrollHeight > element.clientHeight + 2);
      setAtEnd(element.scrollTop + element.clientHeight >= element.scrollHeight - 2);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    element.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', measure);
    };
  }, [text]);

  return (
    <div
      ref={box}
      className={`overview${scrolls ? ' overview-scrolls' : ''}${scrolls && !atEnd ? ' overview-more' : ''}`}
      {...(scrolls ? { tabIndex: 0, role: 'region', 'aria-label': 'Description' } : {})}
    >
      {text}
    </div>
  );
}
