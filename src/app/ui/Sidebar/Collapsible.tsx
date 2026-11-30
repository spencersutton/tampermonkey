import type { ComponentChildren } from 'preact';

import { KEYS } from '../../../shared/keys';
import { useSetting } from '../../server/settings';
import { Icon } from '../icons';

/** Left-edge Reddit-style bar that collapses an expanded section from anywhere along its height. */
export function CollapseRail({
  label,
  onCollapse,
  class: className,
  bodyClass,
  children,
}: {
  label: string;
  onCollapse: () => void;
  class?: string;
  bodyClass?: string;
  children: ComponentChildren;
}) {
  return (
    <div class={className ? `collapse-frame ${className}` : 'collapse-frame'}>
      <button
        type="button"
        class="collapse-rail"
        aria-label={`Collapse ${label}`}
        title={`Collapse ${label}`}
        onClick={onCollapse}
      />
      <div class={bodyClass ? `collapse-body ${bodyClass}` : 'collapse-body'}>{children}</div>
    </div>
  );
}

/** Section whose open/closed state is remembered across sessions. */
export function Collapsible({
  id,
  title,
  children,
}: {
  id: string;
  title: ComponentChildren;
  children: ComponentChildren;
}) {
  const [collapsed, setCollapsed] = useSetting(KEYS.collapsed);
  const open = !collapsed[id];
  const label = typeof title === 'string' ? title : id;
  return (
    <div class="collapsible">
      <button
        type="button"
        class="collapse-head"
        aria-expanded={open}
        onClick={() => setCollapsed({ ...collapsed, [id]: open })}
      >
        <span>{title}</span>
        <Icon name="expandMore" size={20} />
      </button>
      {open && (
        <CollapseRail label={label} onCollapse={() => setCollapsed({ ...collapsed, [id]: true })}>
          {children}
        </CollapseRail>
      )}
    </div>
  );
}
