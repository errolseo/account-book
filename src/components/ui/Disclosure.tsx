import type { ReactNode } from 'react';
import { Collapsible } from '@base-ui/react/collapsible';
import { cn } from './cn.ts';
import { Icon } from '../Icon.tsx';

/** 눌러서 펼치는 영역 (Base UI Collapsible). trigger 오른쪽에 화살표가 붙는다 */
export function Disclosure({ trigger, children, defaultOpen, className, triggerClassName, panelClassName }: {
  trigger: ReactNode; children: ReactNode; defaultOpen?: boolean; className?: string; triggerClassName?: string; panelClassName?: string;
}) {
  return (
    <Collapsible.Root defaultOpen={defaultOpen} className={className}>
      <Collapsible.Trigger className={cn('group flex w-full cursor-pointer items-center gap-2.5 text-left', triggerClassName)}>
        {trigger}
        <Icon name="down" className="size-4 shrink-0 text-ink-3 transition-transform duration-150 group-data-panel-open:rotate-180" />
      </Collapsible.Trigger>
      <Collapsible.Panel
        className={cn(
          'h-[var(--collapsible-panel-height)] overflow-hidden transition-[height] duration-150 ease-out data-ending-style:h-0 data-starting-style:h-0 [&[hidden]:not([hidden=until-found])]:hidden',
          panelClassName,
        )}
      >
        {children}
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}
