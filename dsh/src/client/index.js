// dsh/src/client/index.js — the Cordis client plugin face: binds its stylesheet, the host's dismissal hook and `createPortal` into `applyClient`.
import { IconGaugeOutlineMedium, useDismissOnOutsidePointer } from '@deepseek-ai/dsh-client-ui-primitives';
import { createPortal } from 'react-dom';
import { applyClient } from './plugin.js';
import { TAB_CSS } from './styles.js';
import { SETTINGS_ENTRY } from './settings.js';

export const inject = ['slots', 'locale', 'theme', 'connection'];

export function apply(ctx) {
  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon',
    id: SETTINGS_ENTRY,
  }, IconGaugeOutlineMedium));
  applyClient(ctx, { tabCss: TAB_CSS, useDismissOnOutsidePointer, createPortal });
}
