// The production entry of the host's auxiliary calls (`createSessionCall`) over `llm` and the stream `kit`, its attempts recorded by the real monitor over a numbering appender and a silent publish: the port a case hands the summary call (`summarizeSlots`) in place of the host's own.
import { createInnerMonitor } from '../../dsh/src/inner-monitor.js';
import { createSessionCall } from '../../dsh/src/session-call.js';

export function sessionCallOver(llm, kit) {
  let next = 0;
  const monitor = createInnerMonitor({ appendPluginRecord: () => ++next, publish: () => {} });
  return createSessionCall({ llm, kit, monitor });
}
