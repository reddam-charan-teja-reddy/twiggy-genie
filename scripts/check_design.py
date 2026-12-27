"""Offline documentation validation only. Never issues F001 or contacts a provider."""
import os,sys,hashlib
from pathlib import Path
import json,re
from openapi_spec_validator import validate
from jsonschema import Draft202012Validator as V
os.chdir(Path(__file__).resolve().parents[1])
if not __debug__:raise SystemExit('Run without -O')
d=json.loads(Path('docs/contracts/v1.json').read_text(encoding='utf8'))
validate(d)
s=d['components']['schemas']
def resolve(o):
 if isinstance(o,list):return list(map(resolve,o))
 if not isinstance(o,dict):return o
 if '$ref' in o:return resolve(s[o['$ref'].split('/')[-1]])
 return {k:resolve(v) for k,v in o.items()}
for schema in s.values():V.check_schema(resolve(schema))
tools=d['x-mcp']['tools']
names=re.findall(r'\b[a-z]+_[a-z_]+\b',Path('docs/BRIEF.txt').read_text(encoding='utf8').split('MCP tools:')[1].split('. MCP endpoint')[0])
assert [t['name'] for t in tools]==names and len(names)==8
for t in tools:
 for k in ('inputSchema','outputSchema'):
  x=resolve(t[k]);V.check_schema(x);assert x['type']=='object'
assert set(s['Quote']['properties'])-{'confirmation_id','step'}==set(s['PublicQuote']['properties'])
for n in ['Question','PublicQuote','Conversation','TurnEvent']:
 assert not any(k in json.dumps(resolve(s[n])) for k in ['confirmation_id','challenge','token'])
print(len(d['paths']),sum(map(len,d['paths'].values())),len(s),len(tools),'OpenAPI and resolved schemas valid')
for p in [*Path('.').glob('*.md'),*Path('docs').rglob('*.md')]:
 for l in re.findall(r'\]\(([^)]+)\)',p.read_text(encoding='utf8')):
  if l.startswith('http'):continue
  f,_,a=l.partition('#'); target=p.parent/f
  if sys.argv[1:]==["--snapshot"] and target.as_posix()=="docs/baselines/candidate.json":continue
  assert target.is_file(),(p,l)
  if a:assert 'id="'+a+'"' in target.read_text(encoding='utf8'),l
print('Links OK')
from graphlib import TopologicalSorter
def read(p): return Path(p).read_text(encoding='utf8')
assert d['x-mcp']['protocol']==json.loads(read('docs/contracts/pins.json'))['mcp']
assert d['info']['version']=='0.1.2'
assert 'NOT_PLACED' in str(s['Decision']) and 'NOT_PLACED' in str(s['Conversation'])
g={a:set(re.findall('[A-Z]+',b)) for a,b in re.findall(r'^\| ([A-Z]+) \| ([^|]+) \|',read('docs/EXECUTION.md').split('| ID | Requires |')[1],re.M)}
anc={}
for n in TopologicalSorter(g).static_order(): anc[n]=g[n].union(*(anc[k] for k in g[n]))
assert anc['RELEASE']==set(g)-{'RELEASE'}
assert {'FREEZE','HARNESS','TCONTRACT','TSAFETY'}<=anc['GREADY']
assert all('GREADY' in anc[n] for n in ('BASE','DB','ID','CAT','CART','CHECK','LIFE','EDGE','GENIE','WEB','OBS','READ','BUY','TRACK','CHAT','JOIN','HARDEN','EXTRAS','COMBINED','RELEASE'))
workstreams=('DB','ID','CAT','CART','CHECK','LIFE','EDGE','GENIE','WEB','OBS')
for w in workstreams:
 tw='T'+w
 assert tw in g[w], f'{w} missing test gate {tw}'
 assert anc[tw]==anc['HARNESS']|{'HARNESS'}, f'{tw} must depend solely on HARNESS'
assert 'TSYSTEM' in anc['HARDEN'] and 'TSYSTEM' not in anc['GREADY'] and 'TSYSTEM' not in anc['BASE']
for prefix in ['C','S']:
 assert re.findall(r'^\| ('+prefix+r'\d\d) \|',read('docs/VERIFICATION.md'),re.M)==[f'{prefix}{i:02}' for i in range(1,31)]
print('DAG and scenario IDs OK')
paths=[Path('ARCHITECTURE.md'),Path('AGENTS.md'),Path('docs/BRIEF.txt')]
paths += [Path('docs/'+f+'.md') for f in 'PRD DATASET CASEBOOK AGENT DATA-MODEL CONTRACTS LLD UX STACK EXECUTION DELIVERY VERIFICATION PREFREEZE'.split()]
for folder in ('docs/decisions','docs/contracts','twiggy-dataset'):
 paths.extend(p for p in Path(folder).iterdir() if p.is_file())
target=Path('docs/baselines/candidate.json')
data={'status':'candidate-only','hash':'sha256 raw bytes','files':{p.as_posix():hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(paths)}}
if sys.argv[1:]==['--snapshot']:
 target.parent.mkdir(exist_ok=True)
 target.write_text(json.dumps(data,indent=2)+'\n',encoding='utf8')
elif sys.argv[1:]:raise SystemExit('No arguments to check, --snapshot to replace candidate only')
else:
 previous=json.loads(read(target))
 changed=[f for f in data['files'].keys()|previous['files'].keys() if data['files'].get(f)!=previous['files'].get(f)]
 if changed:raise SystemExit('Review candidate drift: '+str(sorted(changed)))
 assert previous==data
print(len(paths),'design inputs. Candidate only.')

