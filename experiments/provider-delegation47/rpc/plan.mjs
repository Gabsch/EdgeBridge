export const arms=['http','response','bytes'].flatMap(route=>['default','declared'].map(mode=>({route,mode})));
export function plan(compat,opt){
  const rows=[];
  const add=(kind,arm,name,salt,round=-1)=>rows.push({kind,...arms[arm],name,salt,round});
  const foundation=[0,1,5,2,4,3];
  add('identity',0,'identity',0);
  if(opt!=='both'){
    for(const arm of [0,2,4,3,5,1])add('flag',arm,'fixed',1001);
    if(opt!=='app'){
      add('identity',0,'identity',0);
      return rows;
    }
  }
  // With app-side opt-in only, run the terminal cases without the timing sweep.
  for(let round=-1;opt==='both'&&round<6;round++){
    const order=foundation.map(x=>(x+round+6)%6);
    if(compat)order.reverse();
    const shapes=['fixed','fixedFragments'];
    if(!!(round&1)!==compat)shapes.reverse();
    for(const shape of shapes)for(const arm of order)
      add(round<0?'warmup':'timed',arm,shape,(shape==='fixed'?2000:2100)+round,round);
  }
  for(const arm of (compat?[5,4,3,2,1,0]:[0,1,2,3,4,5])){
    add('cancel',arm,'before',3001);
    add('cancel',arm,'declaredPause',3002);
    add('fault',arm,'declaredFault',3003);
    add('recovery',arm,'fixed',3004);
  }
  add('identity',0,'identity',0);
  return rows;
}
