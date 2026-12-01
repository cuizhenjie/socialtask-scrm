import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {runInNewContext} from "node:vm";
import {gunzipSync} from "node:zlib";
import test from "node:test";

// Read the package produced by the real npm pack command, not a mocked manifest.
function entries(path) {
  const tar=gunzipSync(readFileSync(path));
  const files=new Map();
  for(let offset=0;offset+512<=tar.length;) {
    const name=tar.subarray(offset,offset+100).toString().replace(/\0.*$/s,"");
    if(!name) break;
    const size=parseInt(tar.subarray(offset+124,offset+136).toString().replace(/\0.*$/s,"").trim(),8);
    assert.ok(Number.isSafeInteger(size)&&size>=0);
    files.set(name,tar.subarray(offset+512,offset+512+size).toString());
    offset+=512+Math.ceil(size/512)*512;
  }
  return files;
}

test("3cool tarball declares and registers a disposable local workbench; generic Web remains independent",()=>{
  assert.ok(process.env.npm_execpath,"Run this packaging regression with npm test");
  const root=mkdtempSync(join(tmpdir(),"socialtask-pack-test-"));
  const sourceManifest=readFileSync(new URL("../package.json",import.meta.url),"utf8");
  const sourceClient=readFileSync(new URL("../lib/client.js",import.meta.url),"utf8");
  try {
    for(const target of ["3cool","web"]) {
      const args=[fileURLToPath(new URL("../scripts/pack-desktop.mjs",import.meta.url)),
        ...(target==="3cool"?["--3cool"]:[]),join(root,target)];
      const packed=spawnSync(process.execPath,args,{encoding:"utf8"});
      assert.equal(packed.status,0,packed.stderr);
      const result=JSON.parse(packed.stdout);
      assert.equal(result.target,target);
      assert.ok(result.size<8*1024*1024);
      const files=entries(result.archive);
      const manifest=JSON.parse(files.get("package/package.json"));
      assert.equal(manifest.name,"dsh-socialtask");
      assert.equal(manifest.dsh.bundle.patch,"./cordis.patch.yml");
      assert.equal(manifest.dsh.client.platform,"web");
      assert.equal(manifest.exports["./client"],"./lib/client.js");
      assert.deepEqual(manifest.dsh.client.inject,target==="3cool"?["dsh-desktop-workbenches"]:[]);
      assert.equal(manifest.engines.dsh,target==="3cool"?"0.2.2-alpha.2 || >=0.2.2-rc.5 <0.3.0":JSON.parse(sourceManifest).engines.dsh);
      assert.ok(![...files.keys()].some(path=>/\/(node_modules|test|scripts)\//.test(path)));
      let loader;
      runInNewContext(files.get("package/lib/client.js"),{
        window:{__ModuleLoader__:{load(value){loader=value;}}},navigator:{language:"zh-CN"},
      });
      assert.equal(loader.id,manifest.name);
      const plugin=loader.factory(name=>{assert.equal(name,"react");return {createElement(){}};});
      assert.deepEqual(Array.from(plugin.inject),[target==="3cool"?"desktopWorkbenches":"slots"]);
      if(target==="3cool") {
        let registered=0,disposed=0,dispose;
        plugin.apply({effect(fn){dispose=fn();},desktopWorkbenches:{register(descriptor,Panel){
          assert.equal(descriptor.title,"SocialTask 工作台");
          assert.equal(descriptor.customFrame,true);
          assert.equal(descriptor.id,undefined);
          assert.equal(descriptor.repository,undefined);
          assert.equal(typeof Panel,"function");
          registered++;
          return ()=>{disposed++;};
        }}});
        assert.equal(registered,1);
        dispose();
        assert.equal(disposed,1);
      }
    }
    assert.equal(readFileSync(new URL("../package.json",import.meta.url),"utf8"),sourceManifest);
    assert.equal(readFileSync(new URL("../lib/client.js",import.meta.url),"utf8"),sourceClient);
  } finally {rmSync(root,{recursive:true,force:true});}
});
