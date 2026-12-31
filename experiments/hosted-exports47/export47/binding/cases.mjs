import {cases} from './base-cases.mjs';
export {cases,pattern,cap} from './base-cases.mjs';
Object.assign(cases,{
  gateBelow:{bytes:32767,fixed:true},
  gateExact:{bytes:32768,fixed:true},
  gateAbove:{bytes:32769,fixed:true},
  capBelow:{bytes:262143,fixed:true},
  segmented:{bytes:262144,piece:16384,explicit:true}
});
