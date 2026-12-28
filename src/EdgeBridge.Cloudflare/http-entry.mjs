// Included only for launchers that explicitly enable the named HTTP handler.
import { createWorker as createApp } from './app.mjs';
import { createClient } from './outbound.mjs';

export const createWorker = options => createApp({ ...options, createClient });
export default createWorker();
