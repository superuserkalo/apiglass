'use client';

import { type ReactNode, useEffect, useRef, useState } from 'react';

/**
 * Plays its content once, when it comes into view. Without JavaScript, or when somebody prefers less
 * motion, everything is simply there.
 */
export function Reveal({ children, className }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'still' | 'wait' | 'play'>('still');
  useEffect(() => {
    const element = ref.current;
    if (!element || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // Already on screen: leave it alone. Hiding something a person is reading would be worse than no motion.
    if (element.getBoundingClientRect().top < innerHeight * 0.85) return;
    setState('wait');
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        setState('play');
        observer.disconnect();
      },
      { rootMargin: '0px 0px -18% 0px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={ref} className={className} data-reveal={state}>
      {children}
    </div>
  );
}
