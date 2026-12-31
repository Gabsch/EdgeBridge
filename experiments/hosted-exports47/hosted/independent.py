import json,csv,statistics
from pathlib import Path
src=Path(__file__).resolve().parent
h=json.loads((src/'evidence.json').read_text())
metrics=list(csv.DictReader((src/'metrics.csv').open()))
fields='phase index mode kind status headersMs firstMs totalMs complete bytes valid chunks length contentType cache leak instance trace starts finishes pumps calls managed delta pulls reads'.split()
mapping=['stock','window','buffer','direct']
def app(r):
 op=f"{mapping[r['mode']]}/{'fixed' if r['kind']==1 else 'chunks'}/{r['phase']}-{r['index']:02}"
 e=[e for e in h['events']['app'] if e['operation']==op]
 if len(e)==1 and e[0]['outcome']=='ok' and e[0]['exceptions']==0 and e[0]['status']==200 and not e[0]['truncated']:return e[0]
 return {}
for kind,phases in [('fixed',(0,3)),('chunks',(1,2))]:
 rounds=[]
 for i in phases:
  wave=[dict(zip(fields,r,strict=True)) for r in h['waves'][i]['rows']]
  assert len(wave)==14 and len({r['instance'] for r in wave})==1
  assert {r['mode'] for r in wave[1:5]}==set(range(4))
  assert all(r['trace']==1 and r['starts']==r['finishes'] and r['status']==200 and r['complete']==1 and r['valid']==1 and r['bytes']==262144 for r in wave[1:-1])
  for j in [5,9]:
   group={mapping[r['mode']]:r for r in wave[j:j+4]}
   assert len(group)==4
   for r in group.values():
    e=app(r)
    r['appCpu']=e.get('cpuMs')
    r['appWall']=e.get('wallMs')
   rounds.append(group)
 for side in ['stock','window','direct']:
  for key in ['totalMs','firstMs','appCpu','appWall']:
   values=[(pair[side][key],pair['buffer'][key]) for pair in rounds if pair[side][key] is not None and pair['buffer'][key] is not None]
   m,=[r for r in metrics if r['baseline']==side and r['kind']==kind and r['clock']==key]
   assert len(values)==int(m['n'])
   if not values:continue
   a,b=map(statistics.median,zip(*values))
   assert a==float(m['baselineMedian']) and b==float(m['bufferMedian'])
   assert sum(x>y for x,y in values)==int(m['wins'])
   assert abs(a/b-float(m['ratio']))<0.005001 if b>0 else m['ratio']==''
   print(kind,side,key,values,'medians',a,b,m['ratio'])
