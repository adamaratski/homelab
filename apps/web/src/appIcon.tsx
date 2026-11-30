// An application's brand icon, with the plain line icon as the fallback.
// Candidates are tried in order: the configured icon, the app id, the adapter id.
import { type ReactElement, useState } from 'react';
import { ICON_NAMES, Icon } from './icons';

const BRAND_NAME = /^(?:si-|sh-)?[a-z0-9][a-z0-9-]*$/;
// Names the icon server already answered "no" for, so each one is asked once per page load.
const missing = new Set<string>();
// Generic adapters say nothing about which application this is.
const GENERIC = new Set(['web', 'system']);

export function AppIcon({ id, adapter, icon, size }: { id: string; adapter?: string; icon?: string; size: number }): ReactElement {
  const [, bump] = useState(0);
  const line = icon && ICON_NAMES.includes(icon) ? icon : 'box';

  if (icon && /^(https?:\/\/|\/)/.test(icon) && !missing.has(icon)) {
    return (
      <img
        className="app-logo"
        src={icon}
        width={size}
        height={size}
        alt=""
        onError={() => {
          missing.add(icon);
          bump((n) => n + 1);
        }}
      />
    );
  }

  const candidates = [icon && !ICON_NAMES.includes(icon) ? icon : undefined, id, adapter && !GENERIC.has(adapter) ? adapter : undefined].filter(
    (name): name is string => typeof name === 'string' && BRAND_NAME.test(name),
  );
  const name = candidates.find((candidate) => !missing.has(candidate));
  if (!name) return <Icon name={line} size={size} />;
  return (
    <img
      className="app-logo"
      src={`/api/icons/${name}${document.documentElement.style.colorScheme === 'light' ? '' : '?dark=1'}`}
      width={size}
      height={size}
      alt=""
      loading="lazy"
      onError={() => {
        missing.add(name);
        bump((n) => n + 1);
      }}
    />
  );
}
