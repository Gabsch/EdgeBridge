export const phases=[0,1,2,3,4,5];
export const nested=p=>[0,3,4].includes(p);
export function plan(phase){
  if(!phases.includes(phase))throw Error('phase');
  const list=[];
  function add(name,salt,mode,kind,pair=-1){
    const id=phase+'-'+String(list.length).padStart(2,'0');
    list.push({id,phase,name,salt,mode,kind,pair});
  }
  add('identity',0,'default','identity');
  const shapes=[['fixed','fixed','fixed'],['fixedFragments','fixedFragments','fixedFragments'],
      ['fixed','fixed','fixedFragments']][Math.floor(phase/2)];
  for(let i=0;i<shapes.length;i++){
    const modes=i%2?['default','declared']:['declared','default'];
    for(const mode of modes)add(shapes[i],1100+i,mode,i===0?'warmup':'timed',i);
  }
  add('identity',0,'default','identity');
  return list;
}
export const fields='name length reader sends headers abort locked unlocked reads eof inFlight readErrors cancels pulled maxChunk maxBacking scratch assigned detached tailReads tailBytes tailSwitches tailErrors'.split(' ');
export const metrics='status text mode peakReaders starts finishes mono selected pumps timeouts retired pending'.split(' ');
export function pack(r){
  return [metrics.map(k=>r[k]),r.rows.map(row=>fields.map(k=>row[k]))];
}
export function unpack(record){
  const [values,items]=record;
  if(values.length!==metrics.length||items.some(x=>x.length!==fields.length))throw Error('shape');
  const row=(keys,v)=>Object.fromEntries(keys.map((k,i)=>[k,v[i]]));
  return {...row(metrics,values),rows:items.map(v=>row(fields,v))};
}
