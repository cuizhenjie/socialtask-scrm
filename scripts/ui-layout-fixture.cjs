/* Render-only TSX adapter for offline CSS/layout smoke tests. Not a React or Next integration test.
 * It intentionally suppresses effects, API calls, event handlers and authentication; all data is synthetic.
 */
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),cp=require('node:child_process');
const ROOT=path.resolve(__dirname,'..'),WEB=path.join(ROOT,'apps/web'),SRC=path.join(WEB,'src');
const typescript=require(require.resolve('typescript',{paths:[WEB,cp.execFileSync('npm',['root','-g'],{encoding:'utf8'}).trim()]}));
const Fragment=Symbol('fragment'),jsx=(type,props={},key)=>({type,props,key});
let stateStack=[],id=0,route='/admin/messages',scenario='messages';
const h={jsx,jsxs:jsx,Fragment};
const flatten=x=>Array.isArray(x)?x.flatMap(flatten):x==null||typeof x==='boolean'?[]:[x];
const react={useState(initial){const f=stateStack.at(-1),i=f.index++;return [i<f.values.length?f.values[i]:typeof initial==='function'?initial():initial,()=>{}]},useRef(value){return {current:value}},useEffect(){},useLayoutEffect(){},useId(){return 'field-'+(++id)},Children:{toArray:flatten},cloneElement(node,props){return {...node,props:{...node.props,...props}}},isValidElement(node){return node&&typeof node==='object'&&'type' in node}};
const P={Layers3:'M12 2 2 7l10 5 10-5-10-5M2 12l10 5 10-5M2 17l10 5 10-5',LayoutDashboard:'M3 3h7v7H3zM14 3h7v4h-7zM14 11h7v10h-7zM3 14h7v7H3z',Mail:'M3 5h18v14H3zM3 6l9 7 9-7',MessageCircle:'M21 11a9 9 0 0 1-9 9H3l2.5-5A9 9 0 1 1 21 11Z',MessageSquareText:'M3 4h18v13H8l-5 4V4zM7 8h10M7 12h7',ClipboardList:'M8 4H4v18h16V4h-4M8 2h8v5H8zM8 11h8M8 15h8M8 19h5',ClipboardPlus:'M8 4H4v18h16V4h-4M8 2h8v5H8zM8 14h8M12 10v8',UsersRound:'M16 21H2v-3a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5zM20 21v-3a5 5 0 0 0-3-4M13 6a4 4 0 1 1-8 0 4 4 0 0 1 8 0M16 3a4 4 0 0 1 0 8',UserRound:'M20 21H4v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6zM16 6a4 4 0 1 1-8 0 4 4 0 0 1 8 0',ContactRound:'M3 4h18v16H3zM15 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0M6 18a6 6 0 0 1 12 0',Package:'M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10M7 4.5l10 5',Send:'M3 3l19 9-19 9 5-9zM8 12h14',Clapperboard:'M3 8h18v13H3zM3 8l-1-4 18-3 1 4M7 3l3 4M14 2l3 4',Shield:'M12 2 3 6v7c0 4 5 7 9 9 4-2 9-5 9-9V6z',ShieldCheck:'M12 2 3 6v7c0 4 5 7 9 9 4-2 9-5 9-9V6zM8 12l3 3 5-6',Timer:'M12 5v7l3 2M9 2h6M21 13a9 9 0 1 1-18 0 9 9 0 0 1 18 0',Clock3:'M12 6v6h5M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',BarChart3:'M3 3v18h18M8 17v-5M13 17V7M18 17V4',PanelLeftClose:'M3 3h18v18H3zM9 3v18M17 8l-4 4 4 4',PanelLeftOpen:'M3 3h18v18H3zM9 3v18M13 8l4 4-4 4',LogOut:'M9 4H3v16h6M14 8l4 4-4 4M8 12h13',Smartphone:'M7 2h10v20H7zM11 19h2',Menu:'M3 5h18M3 12h18M3 19h18',ChevronRight:'M9 5l7 7-7 7',X:'M5 5l14 14M19 5 5 19',RefreshCcw:'M20 8a8 8 0 0 0-14-2L3 9M3 3v6h6M4 16a8 8 0 0 0 14 2l3-3M21 21v-6h-6',Search:'M15 15l6 6M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0',CheckCircle2:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M7 12l3 3 7-7',AlertTriangle:'M12 3 2 21h20zM12 9v5M12 17v1',ArrowUpRight:'M6 18 18 6M8 6h10v10',ArrowRight:'M3 12h18M15 6l6 6-6 6',ArrowLeft:'M21 12H3M9 6l-6 6 6 6',Activity:'M2 12h5l3-7 4 14 3-7h5',PlayCircle:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M10 8l6 4-6 4z',Inbox:'M3 4h18v16H3zM3 14h5l2 3h4l2-3h5',Info:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 11v6M12 7v1',Workflow:'M2 3h7v7H2zM15 14h7v7h-7zM9 6h6v6M15 17H9v-6',LoaderCircle:'M12 3a9 9 0 1 0 9 9'};
P.Paperclip='M13.234 20.252 21 12.3 M16 6l-8.414 8.586a2 2 0 0 0 0 2.828 2 2 0 0 0 2.828 0l8.414-8.586a4 4 0 0 0 0-5.656 4 4 0 0 0-5.656 0l-8.415 8.585a6 6 0 1 0 8.486 8.486';
P.ChevronDown='m6 9 6 6 6-6';
const icons=new Proxy({},{get(_,name){return ({size=18,strokeWidth=1.8,...props}={})=>jsx('svg',{width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':'true',...props,children:jsx('path',{d:P[name]||'M4 4h16v16H4zM8 12h8'})})}});
const labels={PENDING:'待处理',SUBMITTED:'待审核',COMPLETED:'已完成',REWORK:'退回修改',SERVICE_TICKET:'服务工单',PUBLISH:'作品发布',CONTACT_AUTHOR:'作者联系',OFFICIAL_COMMENT:'官方评论',CONTACT_ASSISTANT:'助理联系',FOLLOWUP:'客户回访',SENT:'已接受',FAILED:'失败',BREACHED:'已违约',ON_TRACK:'正常',AT_RISK:'临近时限'};
const api={display:(x,map)=>map?.[String(x)]||labels[x]||String(x??'—'),stateMap:labels,typeMap:labels,formatDate:x=>String(x??'—'),dateInputFuture:()=> '2026-11-27T18:00',api(){throw Error('network disabled in fixture')},jsonPost(){throw Error('network disabled in fixture')}};
const rows=[{id:1,person_id:11,person_name:'林明远',peer_userid:'fixture-member-01',group_name:'内容运营组',last_message:'请确认冬季素材发布需求和版本。',last_message_at:'11-26 10:24',unread_count:0},{id:2,person_id:12,person_name:'王欣然',peer_userid:'fixture-member-02',group_name:'客服组',last_message:'请核对工单所需的材料。',last_message_at:'11-26 09:47',unread_count:3},{id:3,person_id:13,person_name:'张子铭',peer_userid:'fixture-member-03',group_name:'内容运营组',last_message:'这个工单预计什么时间完成？',last_message_at:'11-25 18:02',unread_count:1},{id:4,person_id:14,person_name:'刘思琪',peer_userid:'fixture-member-04',group_name:'客服组',last_message:'收到，稍后提交处理记录。',last_message_at:'11-25 16:20',unread_count:0},{id:5,person_id:15,person_name:'陈嘉豪',peer_userid:'fixture-member-05',group_name:'发布组',last_message:'已完成素材核对。',last_message_at:'11-24 17:35',unread_count:0}];
const messages=[{id:1,direction:'INBOUND',message_type:'text',content:'你好，请确认本周冬季素材发布需求：\n1. 内容主题是否按冬季新品执行？\n2. 主图和短视频是否需要调整？',message_at:'11-26 10:16'},{id:2,direction:'OUTBOUND',message_type:'text',content:'收到，我会核对当前工单中的内容要求，并将更新结果同步给你。',message_at:'11-26 10:20'},{id:3,direction:'INBOUND',message_type:'text',content:'好的，麻烦把新版素材的要求补充到工单。',message_at:'11-26 10:22'},{id:4,direction:'OUTBOUND',message_type:'text',content:'已登记跟进事项。请以工单中的最新版本为准。',message_at:'11-26 10:24'}];
const tasks=[{id:42,task_no:'TKT-2026-0042',title:'冬季新品素材版本确认',type:'SERVICE_TICKET',assignee_name:'林明远',status:'PENDING',due_at:'11-27 18:00',overdue_at:null},{id:43,task_no:'PUB-2026-0043',title:'本周作品发布与证据提交',type:'PUBLISH',assignee_name:'林明远',status:'SUBMITTED',due_at:'11-27 12:00'},{id:44,task_no:'TKT-2026-0044',title:'服务工单处理记录核验',type:'SERVICE_TICKET',assignee_name:'林明远',status:'COMPLETED',due_at:'11-25 18:00'}];
const dash={
  customers:83,total_tasks:128,completed:91,paused:2,stopped:1,cancelled:0,open_sla_overdue:4,
  board:[
    [42,'PENDING','核对客户需求',21],[45,'REWORK','补充客户反馈',3],
    [43,'SUBMITTED','审核处理结果',10],[44,'COMPLETED','完成客户回访',91],
  ].map(([id,status,title,column_total])=>({id,status,title,column_total,task_no:'TKT-'+id,priority:'NORMAL',
    customer_name:'样例客户',assignee_name:'林明远',due_at:'11-27 18:00'})),
};
function fixtureStates(name){
 if(name!=='Messages')return {Workspace:[false,false],Overview:[dash,false,'','customers'],LoginPage:['','',false,'',true,'/api/auth/wecom/start'],MobileHome:[tasks,'',false,'ALL']}[name]||[];
 const empty=scenario==='empty';
 const ticket={title:'企业微信协助请求 · 林明远',description:messages[2].content,assigneeId:'11',priority:'NORMAL',deadline:'2026-11-27T18:00',sourceMessageId:3};
 // In the same order as Messages' useState calls. useRef and effect hooks do not consume fixture entries.
 return [
   scenario==='notifications'?'outbox':'inbox','',empty?null:rows[0],empty?[]:messages,empty?[]:rows,
   false,'',{},{callback_configured:true,outbound_enabled:true,media_enabled:true},
   false,scenario!=='messages-list',[{id:11,name:'林明远',person_type:'support'}],scenario==='modal',ticket,
   false,true,'', // broadcast dialog, administrator role, broadcast result
   !empty,false, // conversation ready, loading
 ];
}
const modules=new Map(),routeStyles=new Map();
function loadStylesheet(file){
 const css=fs.readFileSync(file,'utf8');
 if(!file.endsWith('.module.css')){routeStyles.set(file,css);return {};}
 const webRequire=require('node:module').createRequire(path.join(WEB,'package.json'));
 const postcss=webRequire('postcss'),local=webRequire('next/dist/compiled/postcss-modules-local-by-default');
 const scope=webRequire('next/dist/compiled/postcss-modules-scope');
 const moduleId=path.relative(SRC,file).replace(/[^a-z0-9_-]/gi,'_');
 const sheet=postcss([local(),scope({generateScopedName:key=>moduleId+'_'+key})]).process(css,{from:file}).sync().root;
 const names={};
 sheet.walkRules(':export',rule=>{rule.walkDecls(decl=>{names[decl.prop]=decl.value;});rule.remove();});
 routeStyles.set(file,sheet.toString());
 return names;
}
const hooks={useRows:()=>({rows:[],loading:false,error:'',reload(){}}),useAction:()=>({busy:false,error:'',message:'',run(){},reset(){}})};
function load(file){file=path.resolve(file);if(modules.has(file))return modules.get(file).exports;const mod={exports:{}};modules.set(file,mod);const src=typescript.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:typescript.ModuleKind.CommonJS,target:typescript.ScriptTarget.ES2022,jsx:typescript.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;const req=(name)=>{
 if(name==='react')return react;if(name==='react/jsx-runtime')return h;if(name==='next/link')return {__esModule:true,default:({children,href,...props})=>jsx('a',{...props,href,children})};if(name==='next/navigation')return {usePathname:()=>route,useRouter:()=>({replace(){},refresh(){}})};if(name==='lucide-react')return icons;if(name==='@/lib/api')return api;if(name==='@/lib/hooks')return hooks;if(name==='@/lib/login-return')return {afterLoginPath:()=>'/admin',cardReturnPath:()=>null};if(name.endsWith('AuthGate'))return {AuthGate:({children})=>typeof children==='function'?children({id:1,role:'admin',username:'admin'}):children};
 // Server-free snapshots show the pre-load state. Real client chunks run in qa-full-ui.py.
 if(name==='next/dynamic')return {__esModule:true,default:(_,options)=>options.loading||(()=>null)};
 // The fixture renders the closed toolbar; interactive popovers run in the Playwright workbench gate.
 if(name==='radix-ui')return {Popover:{Root:({children})=>children,Trigger:({children})=>children,Portal:()=>null,Content:({children})=>children}};
 if(name.startsWith('@/') || name.startsWith('.')){
   const target=name.startsWith('@/')?path.join(SRC,name.slice(2)):path.resolve(path.dirname(file),name);
   if(target.endsWith('.css'))return loadStylesheet(target);
   if(path.extname(target))return load(target);
   return load(fs.existsSync(target+'.tsx')?target+'.tsx':target+'.ts');
 }
 throw Error('unsupported fixture import '+name);};
 vm.runInNewContext('(function(require,module,exports){'+src.replaceAll('import.meta.url', JSON.stringify(require('node:url').pathToFileURL(file).href))+'\n})',{console,window:{location:{search:''}},navigator:{userAgent:''},URLSearchParams,TextEncoder,document:{},setTimeout})(req,mod,mod.exports);return mod.exports;
}
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
function render(node){if(node==null||typeof node==='boolean')return '';if(Array.isArray(node))return node.map(render).join('');if(typeof node!=='object')return esc(node);const {type,props={}}=node;if(type===Fragment)return render(props.children);if(typeof type==='function'){stateStack.push({index:0,values:fixtureStates(type.name)});try{return render(type(props))}finally{stateStack.pop()}}if(typeof type!=='string')throw Error('unsupported element');
 const attrs=Object.entries(props).filter(([k,v])=>!['children','key','ref','dangerouslySetInnerHTML'].includes(k)&&!k.startsWith('on')&&v!=null&&(typeof v!=='boolean'||v||k.startsWith('aria-'))&&!(type==='textarea'&&k==='value')).map(([k,v])=>{const name=({className:'class',htmlFor:'for',tabIndex:'tabindex',strokeWidth:'stroke-width',strokeLinecap:'stroke-linecap',strokeLinejoin:'stroke-linejoin',viewBox:'viewBox',autoComplete:'autocomplete',maxLength:'maxlength'})[k]||k;if(k==='style')v=Object.entries(v).map(([p,x])=>p.replace(/[A-Z]/g,c=>'-'+c.toLowerCase())+':'+(typeof x==='number'&&x!==0&&!['opacity','flex','zIndex','fontWeight','lineHeight'].includes(p)?x+'px':x)).join(';');return typeof v==='boolean'&&!k.startsWith('aria-')?name:name+'="'+esc(v)+'"';}).join(' ');
 const open='<'+type+(attrs?' '+attrs:'')+'>';return ['input','img','br','hr','meta','link'].includes(type)?open:open+(type==='textarea'?esc(props.value||''):render(props.children))+'</'+type+'>';
}
const preflight='*,::before,::after{box-sizing:border-box;border-width:0;border-style:solid}body,h1,h2,h3,p,dl,dd{margin:0}h1,h2,h3{font-size:inherit;font-weight:inherit}button,input,select,textarea{font-family:inherit;font-size:100%;margin:0;padding:0;color:inherit}button{background-color:transparent;background-image:none}svg{display:inline-block;vertical-align:middle}a{color:inherit;text-decoration:inherit}';
function html(which,legacy){scenario=which;id=0;modules.clear();routeStyles.clear();let app;
 if(which==='login')app=jsx(load(path.join(SRC,'app/login/page.tsx')).default,{});
 else if(which==='mobile')app=jsx(load(path.join(SRC,'app/m/page.tsx')).default,{});
 else {route=which==='dashboard'?'/admin':'/admin/messages';const Shell=load(path.join(SRC,'components/AdminShell.tsx')).AdminShell;const Page=load(path.join(SRC,'app/(admin)',route,'page.tsx')).default;app=jsx(Shell,{children:jsx(Page,{})});}
 const body=render(app);
 const css=[legacy,path.join(SRC,'app/redesign.css'),path.join(SRC,'app/workspace-system.css')].map(file=>fs.readFileSync(file,'utf8')).concat([...routeStyles.values()]).join('\n');
 return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>SocialTask · 离线布局样例</title><style>'+preflight+'\n'+css+'</style></head><body>'+body+'<div style="position:fixed;right:5px;bottom:4px;z-index:200;pointer-events:none;background:#132746;color:white;font:10px/1.4 sans-serif;padding:3px 6px;border-radius:4px;opacity:.88">OFFLINE FIXTURE / 模拟数据</div></body></html>';
}
const which=process.argv[2]||'messages';if(!['messages','messages-list','dashboard','mobile','login','modal','notifications','empty'].includes(which))throw Error('unknown scenario');process.stdout.write(html(which,process.env.UI_LEGACY_CSS||path.join(SRC,'app/globals.css')));
