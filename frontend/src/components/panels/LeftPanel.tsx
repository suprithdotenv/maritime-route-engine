import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

interface Props {
  children: React.ReactNode;
  collapsed: boolean;
  onToggleCollapsed: () => void;
}

/**
 * Google-Maps-style left side panel (full height on ≥ sm), bottom sheet on narrow screens.
 */
export const LeftPanel: React.FC<Props> = ({ children, collapsed, onToggleCollapsed }) => (
  <>
    <aside
      className={`fixed inset-x-0 bottom-0 z-[600] flex max-h-[62vh] flex-col rounded-t-2xl bg-white shadow-[0_-2px_12px_rgba(0,0,0,0.2)] transition-transform duration-200
        sm:absolute sm:inset-y-0 sm:left-0 sm:right-auto sm:max-h-none sm:w-[408px] sm:rounded-none sm:shadow-[0_0_16px_rgba(0,0,0,0.25)]
        ${collapsed ? 'translate-y-[calc(100%-44px)] sm:-translate-x-full sm:translate-y-0' : ''}`}
    >
      <button type="button" onClick={onToggleCollapsed} className="mx-auto mt-2 h-1.5 w-10 shrink-0 rounded-full bg-gray-300 sm:hidden" aria-label="Toggle panel" />
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">{children}</div>
    </aside>
    <button
      type="button"
      onClick={onToggleCollapsed}
      className={`absolute top-1/2 z-[600] hidden h-12 w-6 -translate-y-1/2 items-center justify-center rounded-r-lg bg-white text-gsub shadow-md hover:text-gtext sm:flex ${collapsed ? 'left-0' : 'left-[408px]'}`}
      aria-label={collapsed ? 'Expand side panel' : 'Collapse side panel'}
      title={collapsed ? 'Expand side panel' : 'Collapse side panel'}
    >
      {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
    </button>
  </>
);
