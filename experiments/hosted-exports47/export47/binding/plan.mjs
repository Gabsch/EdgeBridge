export const modes=['stock','window','buffer','direct'];
export const kinds=['id','fixed','chunks','pause','fault','deny','unknown','range','old','down','short','unannounced','oversize'];
export const phases=[0,1,2,3,4,5,6,7];
export const signature='9c6c0eb3-5b60-4cf5-b49f-e1d8da1c04ad';
export const fields='phase index mode kind status headersMs firstMs totalMs complete bytes valid chunks length contentType cache leak instance trace starts finishes pumps calls managed delta pulls reads'.split(' ');
export function plan(phase){
 if(!phases.includes(phase))throw Error('phase');
 const list=[];
 function add(mode,kind,lane,round=-1){
  const index=list.length,id=phase+'-'+String(index).padStart(2,'0');
  list.push({id,index,phase,mode,kind,lane,round});
 }
 add('stock','id','identity');
 if(phase<=3){
   // A balanced Williams square for each shape. Rows use all ordered transitions once.
   const kind=phase===0||phase===3?'fixed':'chunks';
   const order=[[0,1,3,2],[1,2,0,3],[2,3,1,0],[3,0,2,1]];
   const start=phase<2?0:2;
   for(const i of [3,2,1,0])add(modes[i],kind,'warmup');
   for(let round=start;round<start+2;round++){
    for(const i of order[round])add(modes[i],kind,'timed',round);
   }
 }else{
   const controls=[['deny','unknown','range'],['old','short','oversize'],['down','unannounced','pause'],['fault','fixed']];
   for(const kind of controls[phase-4])for(const mode of modes)add(mode,kind,kind==='fixed'?'recovery':'control');
 }
 add('stock','id','identity');
 return list;
}
