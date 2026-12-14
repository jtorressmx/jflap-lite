import type { RefObject } from 'react';
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

/**
 * Displays help for the hovered or keyboard-focused control in a contextual window.
 * @param props - Component options.
 * @param props.containerRef - Reference to the contextual window containing the controls.
 * @returns The tooltip layer rendered in the document body.
 */
export function PopoverTooltip({
   containerRef,
}: {
   containerRef: RefObject<HTMLDivElement | null>;
}) {
   const tooltipRef = useRef<HTMLSpanElement>(null);

   useEffect(() => {
      const container = containerRef.current;
      const tooltip = tooltipRef.current;
      if (!container || !tooltip) return;
      let frame: number | null = null;

      /**
       * Positions the tooltip for the active control. Takes no input.
       * @returns No value.
       */
      const updateTooltip = (): void => {
         frame = null;
         const trigger =
            container.querySelector('[data-tooltip]:hover') ??
            container.querySelector('[data-tooltip]:is(:focus-visible, :has(> :focus-visible))');
         const label = trigger?.getAttribute('data-tooltip');
         if (!trigger || !label) {
            tooltip.hidden = true;
            return;
         }

         const anchor = trigger.getBoundingClientRect();
         const panel = container.getBoundingClientRect();
         if (
            anchor.bottom <= panel.top ||
            anchor.top >= panel.bottom ||
            anchor.right <= panel.left ||
            anchor.left >= panel.right
         ) {
            tooltip.hidden = true;
            return;
         }

         if (tooltip.textContent !== label) tooltip.textContent = label;
         tooltip.hidden = false;
         const viewport = document.documentElement;
         const gap = parseFloat(getComputedStyle(tooltip).getPropertyValue('--space-2'));
         const { offsetWidth: width, offsetHeight: height } = tooltip;
         const left = anchor.left + (anchor.width - width) / 2;
         const above = anchor.top - height - gap;
         const below = anchor.bottom + gap;
         const maxTop = viewport.clientHeight - height - gap;
         const preferBelow = trigger.closest('.popover-heading, .transition-multiple-heading');
         const [preferred, alternative] = preferBelow ? [below, above] : [above, below];
         const top = preferred >= gap && preferred <= maxTop ? preferred : alternative;

         tooltip.style.left = `${Math.max(gap, Math.min(left, viewport.clientWidth - width - gap))}px`;
         tooltip.style.top = `${Math.max(gap, Math.min(top, maxTop))}px`;
      };

      /**
       * Schedules an update before the next paint. Takes no input.
       * @returns No value.
       */
      function scheduleUpdate(): void {
         if (frame === null) frame = requestAnimationFrame(updateTooltip);
      }

      const interactionEvents = ['pointerover', 'pointerout', 'focusin', 'focusout'];
      for (const event of interactionEvents) container.addEventListener(event, scheduleUpdate);
      window.addEventListener('scroll', scheduleUpdate, true);
      window.addEventListener('resize', scheduleUpdate);
      const mutations = new MutationObserver(scheduleUpdate);
      mutations.observe(container, {
         subtree: true,
         childList: true,
         attributeFilter: ['data-tooltip', 'style'],
      });
      updateTooltip();

      return () => {
         if (frame !== null) cancelAnimationFrame(frame);
         mutations.disconnect();
         for (const event of interactionEvents)
            container.removeEventListener(event, scheduleUpdate);
         window.removeEventListener('scroll', scheduleUpdate, true);
         window.removeEventListener('resize', scheduleUpdate);
      };
   }, [containerRef]);

   return createPortal(
      <span ref={tooltipRef} className="popover-tooltip" hidden aria-hidden="true" />,
      document.body
   );
}
