export const bindings={
  BLUE:{slot:'blue',revision:1,policy:'checked'},
  GREEN:{slot:'green',revision:2,policy:'checked'},
  BASE_BLUE:{slot:'blue',revision:1,policy:'control'},
  BASE_GREEN:{slot:'green',revision:2,policy:'control'},
  WRONG:{slot:'green',revision:2,policy:'crossed'},
  EMPTY:null,
  MISSING:{slot:'blue',policy:'checked'},
  STALE:{slot:'green',revision:1,policy:'checked'},
  UNKNOWN:{slot:'purple',revision:2,policy:'checked'},
  EXTRA:{slot:'green',revision:2,policy:'checked',other:'blue'}
};
const sequence=['BLUE','GREEN','GREEN','BLUE'];
const wave=(baseline)=>sequence.map(binding=>({binding:(baseline?'BASE_':'')+binding,salt:1200}));
export const plan=[
  {binding:'EMPTY',denied:true,salt:1200},
  {binding:'BLUE',identity:true},
  ...wave(true),...wave(false),
  ...['EMPTY','MISSING','STALE','UNKNOWN','EXTRA'].map(binding=>({binding,denied:true,salt:1200})),
  {binding:'WRONG',salt:1200},
  {binding:'GREEN',salt:1200},
  {binding:'BLUE',salt:1401,hold:true},{binding:'GREEN',salt:1402,sibling:true},
  {binding:'GREEN',salt:1411,hold:true},{binding:'BLUE',salt:1412,sibling:true},
  {binding:'GREEN',salt:1200},
  {binding:'BLUE',salt:1200},
  {binding:'GREEN',identity:true}
];
export const batches=[[0,2],[2,10],[10,17],[17,24]];
export const path=s=>s.identity?'/identity':'/run/'+(s.hold?'during':'fixed')+'/'+s.salt+'/4096';
