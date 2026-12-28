// Imported before the Worker in disposable timer controls only. Record scalar
// observations. A missing event cannot tell us why a host wake disappeared.
const set = globalThis.setTimeout.bind(globalThis);
const clear = globalThis.clearTimeout.bind(globalThis);
const scheduled = new Map();
let number = 0;
export const events = [];

globalThis.setTimeout = function (callback, delay, ...args) {
  const start = Date.now();
  const id = ++number;
  const record = type => events.push([type, id, Number(delay), Date.now() - start]);
  record('set');
  const handle = set(function (...passed) {
    scheduled.delete(handle);
    record('fired');
    return callback.apply(this, passed);
  }, delay, ...args);
  scheduled.set(handle, record);
  return handle;
};

globalThis.clearTimeout = function (handle) {
  scheduled.get(handle)?.('cleared');
  scheduled.delete(handle);
  return clear(handle);
};
