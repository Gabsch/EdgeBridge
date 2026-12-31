export const cap = 262144;
export const modes = ['default', 'byob', 'adaptive', 'declared', 'min4k'];
export const cases = {
  empty: {bytes:0, fixed:true},
  tiny: {bytes:17, piece:2},
  short: {bytes:4097, piece:1024},
  below: {bytes:cap-1, piece:cap},
  exact: {bytes:cap, piece:cap},
  fragmented: {bytes:cap, piece:1024},
  fixed: {bytes:cap, fixed:true},
  fixedFragments: {bytes:cap, piece:1024, explicit:true},
  unaligned: {bytes:cap+1, piece:65537},
  over: {bytes:cap+1, piece:cap+1},
  farOver: {bytes:cap+98304, piece:cap+98304},
  headerOver: {bytes:cap+1, fixed:true},
  before: {bytes:0, pause:'headers'},
  during: {bytes:257, pause:'read'},
  declaredPause: {bytes:257, claim:cap, pause:'read'},
  declaredFault: {bytes:257, claim:cap, fault:true},
  truncated: {bytes:257, claim:cap},
  error: {bytes:257, fault:true},
  upstream: {bytes:31, fixed:true, status:503},
  recovered: {bytes:32769, piece:8192}
};
export const pattern = (i,salt) => (salt + i*31 + (i>>>8)*17 + (i>>>16)*71) & 255;
