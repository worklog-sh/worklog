import { updateRcConfig, type UpdateRcOptions } from '../config/rc-writer.js';

export type { UpdateRcOptions };

/** Updates only `telemetryEnabled` in ~/.worklogrc (or WORKLOG_CONFIG) without clobbering other keys. */
export const updateTelemetryPreference = (enabled: boolean, options: UpdateRcOptions): string => {
  return updateRcConfig({ telemetryEnabled: enabled }, options);
};
