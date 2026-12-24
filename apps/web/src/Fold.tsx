import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { usePhone } from './usePhone';

/** Heading and content; on phones the content opens with a tap. */
export function Fold({
  head,
  children,
}: {
  head: ReactNode;
  children: ReactNode;
}) {
  if (!usePhone())
    return (
      <>
        {head}
        {children}
      </>
    );
  return (
    <details className="fold">
      <summary>
        {head}
        <ChevronDown size={18} aria-hidden="true" />
      </summary>
      <div className="fold-content">{children}</div>
    </details>
  );
}
