const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
require('../core.js');const C=TransferCore;
function context(){
  const elements={};
  const ctx=vm.createContext({URL,URLSearchParams,structuredClone,console,setTimeout:fn=>{fn();return 0;},chrome:{storage:{local:{get:()=>new Promise(()=>{})}}},document:{getElementById:id=>elements[id]??(elements[id]={value:'',textContent:''})}});
  for(const file of ['core.js','injected.js','updates.js','app.js'])vm.runInContext(fs.readFileSync(require.resolve('../'+file),'utf8'),ctx);
  vm.runInContext(`issue={key:'X-22242',url:'https://jira.mos.social/browse/X-22242',subject:'Task [22242]',images:[],imageNames:{}};
    settings=()=>({jira:{key:issue.key},destination:'redmine',redmine:'https://rm.oblteh.ru',project:'KIS'});
    job={source:issue.url,stage:'sending',destination:'redmine'};save=async()=>{};posts=0;
    createRedmine=async()=>{posts++;};`,ctx);
  return ctx;
}
test('legacy saved base migrates to the root, unrelated URLs are rejected',()=>{
  for(const url of ['https://rm.oblteh.ru','https://rm.oblteh.ru/','https://rm.oblteh.ru/redmine','https://rm.oblteh.ru/redmine/'])assert.equal(C.redmineBase(url),'https://rm.oblteh.ru');
  for(const url of ['https://rm.oblteh.ru.evil/','https://other.ru/','http://rm.oblteh.ru','https://u:p@rm.oblteh.ru/','https://rm.oblteh.ru/issues'])assert.throws(()=>C.redmineBase(url));
});
test('success links support Redmine 7 and legacy paths',()=>{
  for(const url of ['https://rm.oblteh.ru/issues/55902','https://rm.oblteh.ru/redmine/issues/55902?x=1#note'])assert.deepEqual(C.redmineIssue(url),{id:'55902',url:'https://rm.oblteh.ru/issues/55902'});
  for(const url of ['https://other.ru/issues/55902','https://rm.oblteh.ru/issues/new','https://rm.oblteh.ru/issues'])assert.equal(C.redmineIssue(url),null);
});
test('retry of uncertain creation recovers an existing task without POST',async()=>{
  const ctx=context();vm.runInContext("findExisting=async()=>({id:'55902',url:'https://rm.oblteh.ru/issues/55902'});",ctx);
  await vm.runInContext('transfer()',ctx);
  assert.equal(vm.runInContext('posts',ctx),0);assert.equal(vm.runInContext('job.stage',ctx),'preparing');
  assert.equal(vm.runInContext('job.result',ctx),'https://rm.oblteh.ru/issues/55902');
});
test('failed or empty recovery never authorizes another POST',async()=>{
  for(const lookup of ["async()=>null","async()=>{throw Error('HTTP 500');}","async()=>{throw Error('Найдено несколько задач');}"]){
    const ctx=context();vm.runInContext('findExisting='+lookup,ctx);
    await assert.rejects(vm.runInContext('transfer()',ctx));
    assert.equal(vm.runInContext('job.stage',ctx),'sending');assert.equal(vm.runInContext('posts',ctx),0);
  }
});
test('recovery searches the original project after editing settings',async()=>{
  const ctx=context();vm.runInContext(`job.fingerprint=JSON.stringify({s:{destination:'redmine',redmine:'https://rm.oblteh.ru/redmine',project:'Original'}});
    findExisting=async s=>{if(s.project!=='Original'||s.redmine!=='https://rm.oblteh.ru')throw Error('wrong settings');return {id:'55902',url:'https://rm.oblteh.ru/issues/55902'};};`,ctx);
  await vm.runInContext('transfer()',ctx);assert.equal(vm.runInContext('job.stage',ctx),'preparing');
});
test('recovery cannot acknowledge another source or destination',async()=>{
  for(const change of ["job.source='other'","job.destination='jira'"]){
    const ctx=context();vm.runInContext(change+";findExisting=async()=>{throw Error('lookup should not run');};",ctx);
    await assert.rejects(vm.runInContext('transfer()',ctx),/Сначала/);assert.equal(vm.runInContext('posts',ctx),0);
  }
});
test('server error headings are separated from validation errors',()=>{
  const ctx=context();vm.runInContext("document.title='Redmine 500 error';document.querySelectorAll=()=>[{textContent:'Internal error'}];",ctx);
  assert.equal(vm.runInContext('Injected.redmineOutcome().serverError',ctx),true);
  vm.runInContext("document.title='New issue';document.querySelectorAll=()=>[];document.getElementById=()=>({innerText:'Subject is blank'});",ctx);
  assert.equal(vm.runInContext('Injected.redmineOutcome().serverError',ctx),false);
  assert.equal(vm.runInContext('Injected.redmineOutcome().validation',ctx),'Subject is blank');
});
test('creation recognizes root task URL and verifies files without recovery lookup',async()=>{
  const ctx=context();vm.runInContext(fs.readFileSync(require.resolve('../app.js'),'utf8').match(/async function createRedmine[\s\S]*?(?=\n\$\('read'\))/)[0],ctx);
  vm.runInContext(`prepareRedmine=async()=>({id:1});recordCompletion=async()=>{};
    API.tabs={get:async()=>({status:'complete',url:'https://rm.oblteh.ru/issues/55902'})};
    inTab=async(id,name)=>name==='verifyRedmine'?{missing:[],notRendered:[]}:true;
    findExisting=async()=>{throw Error('unnecessary recovery');};`,ctx);
  await vm.runInContext('createRedmine({},[])',ctx);
  assert.equal(vm.runInContext('job.stage',ctx),'done');assert.equal(vm.runInContext('job.result',ctx),'https://rm.oblteh.ru/issues/55902');
});
test('500 after submission checks for the task instead of submitting again',async()=>{
  const ctx=context();vm.runInContext(fs.readFileSync(require.resolve('../app.js'),'utf8').match(/async function createRedmine[\s\S]*?(?=\n\$\('read'\))/)[0],ctx);
  vm.runInContext(`prepareRedmine=async()=>({id:1});
    API.tabs={get:async()=>({status:'complete',url:'https://rm.oblteh.ru/issues'})};
    inTab=async(id,name)=>{if(name==='submitRedmine'){posts++;return true;}return {serverError:true,validation:''};};
    findExisting=async()=>({id:'55902',url:'https://rm.oblteh.ru/issues/55902'});`,ctx);
  await vm.runInContext("createRedmine({destination:'redmine'},[])",ctx);
  assert.equal(vm.runInContext('posts',ctx),1);assert.equal(vm.runInContext('job.stage',ctx),'preparing');
});
test('resuming a legacy update uses the canonical task URL for POST',async()=>{
  const ctx=context();vm.runInContext(`tabFor=async url=>{if(url!=='https://rm.oblteh.ru/issues/55902')throw Error('legacy POST redirect');return {id:1};};
    inTab=async(id,name,args)=>{if(args[3].url!=='https://rm.oblteh.ru/issues/55902')throw Error('legacy target');return {ok:true};};recordCompletion=async()=>{};`,ctx);
  await vm.runInContext("updateRedmine({},[],{id:'55902',url:'https://rm.oblteh.ru/redmine/issues/55902'})",ctx);
  assert.equal(vm.runInContext('job.result',ctx),'https://rm.oblteh.ru/issues/55902');
});
test('Redmine 7 pagination searches root URLs through the last page',async()=>{
  const ctx=context(),requests=[];
  const row={id:'issue-55902',querySelectorAll:()=>[{getAttribute:()=>'/issues/55902',textContent:'Task [22242]'}]};
  const pages={form:{querySelector:()=>null,querySelectorAll:()=>[{value:'7',textContent:'KIS'}]},
    first:{querySelector:s=>s==='table.issues, .nodata'?{}:s.includes('.pagination')?{getAttribute:()=>'/issues?page=2'}:null,querySelectorAll:()=>[]},
    second:{querySelector:s=>s==='table.issues, .nodata'?{}:null,querySelectorAll:()=>[row]}};
  ctx.DOMParser=class{parseFromString(text){return pages[text];}};
  ctx.fetch=async url=>{requests.push(url);return {ok:true,text:async()=>url.endsWith('/new')?'form':url.includes('page=2')?'second':'first'};};
  const result=await vm.runInContext("Injected.searchRedmine({redmine:'https://rm.oblteh.ru',project:'KIS'},'22242')",ctx);
  assert.equal(result.length,1);assert.equal(result[0].url,'https://rm.oblteh.ru/issues/55902');assert.equal(requests.length,3);
});
