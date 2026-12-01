import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {apply, workbenchRoute, WORKBENCH_CONFIG_PATH} from "../lib/index.js";

function reply(route,method) {
  const reply={};
  route.handler({method},{writeHead(status,headers){Object.assign(reply,{status,headers});},end(body){reply.body=body;}});
  return reply;
}

test("registers a scoped no-cache entry descriptor without exposing credentials",()=>{
  const actual=[];
  apply({effect:fn=>fn(),tools:{register(){}},skills:{registerProvider(){}},
    inject(deps,fn){assert.deepEqual(deps,["webServer"]);fn({effect:fn=>fn(),webServer:{register:r=>actual.push(r)}});}});
  assert.equal(actual.length,1);
  assert.equal(actual[0].path,WORKBENCH_CONFIG_PATH);
  const route=workbenchRoute(()=> "https://crm.example.test/login");
  assert.equal(route.kind,"exact");
  const get=reply(route,"GET");
  assert.equal(get.headers["cache-control"],"no-store");
  assert.deepEqual(JSON.parse(get.body),{status:"ready",workbenchUrl:"https://crm.example.test/"});
  assert.equal(reply(route,"HEAD").body,undefined);
  assert.equal(reply(route,"POST").status,405);
  assert.deepEqual(JSON.parse(reply(workbenchRoute(()=>undefined),"GET").body),{status:"not-configured",workbenchUrl:null});
  const invalid=reply(workbenchRoute(()=>"https://user:fixture-secret@crm.example.test"),"GET").body;
  assert.deepEqual(JSON.parse(invalid),{status:"invalid-address",workbenchUrl:null});
  assert.doesNotMatch(invalid,/fixture-secret/);
});

test("Web client contribution registers just the sidebar and matching workbench panel",()=>{
  let loader;
  runInNewContext(readFileSync(new URL("../lib/client.js",import.meta.url),"utf8"),{
    window:{__ModuleLoader__:{load(v){loader=v;}}},navigator:{language:"zh-CN"},
  });
  assert.equal(loader.id,"dsh-socialtask");
  const mod=loader.factory(name=>{assert.equal(name,"react");return {createElement(){}};});
  const slots=[];
  mod.apply({slots:{inject(_name,fn){fn();},register(options,render){slots.push({options,render});}}});
  assert.equal(slots[0].options.label(),"SocialTask 工作台");
  assert.equal(slots[0].options.id,slots[1].options.key);
  assert.deepEqual(slots.map(s=>s.options.name),["sidebar.panellist","main"]);
});

test("a retained workbench waits while hidden and refreshes its entry on activation",async()=>{
  let loader,Panel,effect,dependencies,requestCount=0;
  const states=[];
  runInNewContext(readFileSync(new URL("../lib/client.js",import.meta.url),"utf8"),{
    window:{__ModuleLoader__:{load(value){loader=value;}}},navigator:{language:"zh-CN"},
    URL,AbortController,setTimeout,clearTimeout,
    fetch:async()=>{requestCount++;return {ok:true,json:async()=>({status:"ready",workbenchUrl:"https://crm.example.test/"})};},
  });
  const mod=loader.factory(()=>({createElement(){},useState:()=>[{status:"loading"},value=>states.push(value)],
    useEffect(fn,deps){effect=fn;dependencies=deps;}}));
  mod.apply({slots:{inject(_name,fn){fn();},register(options,render){if(options.name==="main")Panel=render;}}});
  Panel({active:false});
  assert.deepEqual(Array.from(dependencies),[false]);
  assert.equal(effect(),undefined);
  assert.equal(requestCount,0);
  Panel({active:true});
  assert.deepEqual(Array.from(dependencies),[true]);
  const cleanup=effect();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(requestCount,1);
  assert.equal(states[0].status,"loading");
  assert.equal(states.at(-1).status,"ready");
  cleanup();
  // A generic Web slot supplies no active prop and must still fetch its entry.
  Panel();
  assert.deepEqual(Array.from(dependencies),[true]);
});
