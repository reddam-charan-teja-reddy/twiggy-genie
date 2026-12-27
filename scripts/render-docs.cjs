// Documentation tool only. Run from the workspace root. See docs/DIAGRAMS.md.
const fs=require('node:fs'), path=require('node:path'), os=require('node:os'), crypto=require('node:crypto')
const tools=path.join(os.tmpdir(),'twiggy-doc-tools','node_modules')
const puppeteer=require(path.join(tools,'puppeteer-core'))
const check=process.argv.includes('--check')
const files=['.', 'docs','docs/decisions'].flatMap(dir=>fs.readdirSync(dir).filter(f=>f.endsWith('.md')).map(f=>path.join(dir,f)))
const read=f=>fs.readFileSync(f,'utf8').replaceAll('\r\n','\n')
const rows=[], seen=new Set()
const out='docs/svg'
fs.mkdirSync(out,{recursive:true})
function ensure(ok,message){if(!ok)throw Error(message)}
async function main(){
const browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true})
try{
const page=await browser.newPage()
await page.addScriptTag({path:path.join(tools,'mermaid/dist/mermaid.min.js')})
await page.evaluate(()=>mermaid.initialize({startOnLoad:false,securityLevel:'strict',theme:'base',htmlLabels:false,deterministicIds:true,deterministicIDSeed:'twiggy',flowchart:{htmlLabels:false,curve:'linear'},themeVariables:{fontFamily:'Arial, sans-serif',fontSize:'16px',primaryColor:'#e0f2f1',primaryTextColor:'#102e40',primaryBorderColor:'#14776e',lineColor:'#455a72',secondaryColor:'#fff2db',tertiaryColor:'#f1f5fb',actorBkg:'#e0f2f1',actorBorder:'#14776e',signalTextColor:'#102e40',background:'#ffffff'}}))
for(const file of files){
 const md=read(file)
 const blocks=[...md.matchAll(/<!-- diagram: ([a-z0-9-]+) \| (.+?) \| (.+?) -->\n\x60{3}mermaid\n([\s\S]*?)\n\x60{3}/g)]
 ensure(blocks.length===(md.match(/^\x60{3}mermaid/gm)||[]).length,'Unlabelled diagram '+file)
 for(const [,id,title,why,source] of blocks){
 ensure(!seen.has(id),id);seen.add(id)
 if(id==='dependencies'){
 const expected=[...md.split('| ID | Requires |')[1].matchAll(/^\| ([A-Z]+) \| ([^|]+) \|/gm)].flatMap(([,child,ps])=>(ps.match(/[A-Z]+/g)||[]).map(p=>p+' --> '+child))
 const actual=source.split('\n').slice(1).map(x=>x.trim()).filter(Boolean)
 ensure(JSON.stringify(expected.sort())===JSON.stringify(actual.sort()),'Dependency diagram differs from execution table')
 }
 const target=out+'/'+id+'.svg'
 const digest=crypto.createHash('sha256').update(source).digest('hex')
 const svg=await page.evaluate(async ({source,id,title,digest})=>{
 const {svg}=await mermaid.render('tg-'+id,source)
 const dom=new DOMParser().parseFromString(svg,'image/svg+xml')
 const root=dom.documentElement
 if(root.localName!=='svg'||dom.querySelector('foreignObject,script,.error-icon,parsererror'))throw Error(id+' invalid or nonportable')
 const [, ,w,h]=root.getAttribute('viewBox').split(/\s+/).map(Number)
 if(!(w>0&&h>0)||!root.querySelector('text'))throw Error(id+' empty')
 for(const r of root.querySelectorAll('.edgeLabel rect.background'))r.setAttribute('style','fill:#fff!important;stroke:none!important')
 for(const t of root.querySelectorAll('.edgeLabel text,.edgeLabel tspan'))t.setAttribute('style','fill:#102e40!important;color:#102e40!important')
 root.setAttribute('width',Math.ceil(w));root.setAttribute('height',Math.ceil(h));root.setAttribute('style','background:white')
 root.setAttribute('aria-label',title);root.setAttribute('data-source',digest)
 return new XMLSerializer().serializeToString(root)
 },{source,id,title,digest})
 if(!check) fs.writeFileSync(target,svg+'\n')
 const saved=read(target)
 ensure(saved.includes('data-source="'+digest+'"')&&saved.includes('aria-label="'+title+'"'),'stale '+id)
 await page.evaluate(async svg=>{const i=new Image();i.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);await i.decode();if(!i.naturalWidth)throw Error('decode failed')},saved)
 const rel=path.relative('docs',file).replaceAll('\\','/')
 rows.push('| ['+title+']('+rel+'#'+id+') | '+why+' | [SVG](svg/'+id+'.svg) |')
 ensure(md.includes('<a id="'+id+'"></a>'),'missing anchor '+id)
 console.log(id)
 }}
 ensure(fs.readdirSync(out).filter(x=>x.endsWith('.svg')).every(x=>seen.has(x.slice(0,-4))),'orphan SVG')
 const file='docs/DIAGRAMS.md', index=read(file),updated=index.replace(/<!-- start -->[\s\S]*?<!-- stop -->/,'<!-- start -->\n\n| Editable source | Purpose | Export |\n| --- | --- | --- |\n'+rows.join('\n')+'\n\n<!-- stop -->')
 if(check)ensure(index===updated,'stale index');else fs.writeFileSync(file,updated)
 console.log(rows.length+' diagrams')
}finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
