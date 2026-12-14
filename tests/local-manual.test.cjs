const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
require('../core.js');const C=TransferCore;
function context(){
  const nodes={},ctx=vm.createContext({URL,URLSearchParams,structuredClone,Blob,console,setTimeout,chrome:{storage:{local:{get:()=>new Promise(()=>{})}}},document:{getElementById:id=>nodes[id]??(nodes[id]={value:'',textContent:''})}});
  for(const name of ['core.js','injected.js','updates.js','app.js'])vm.runInContext(fs.readFileSync(require.resolve('../'+name),'utf8'),ctx);
  vm.runInContext(`issue={key:'X-22334',url:'https://jira.mos.social/browse/X-22334',subject:'Task [22334]',jiraDescription:'Original description',images:[]};
    job={id:'run-1',source:issue.url,destination:'jira',stage:'preparing'};save=async()=>{};recordCompletion=async()=>{};
    cache=new Map();fileStore=async(k,v)=>{if(v)cache.set(k,v);return cache.get(k);};download=async()=>{};blobData=async()=>'';
    files=[];tabs=[];calls=[];API.tabs={create:async options=>{tabs.push(options);return {id:1};},get:async()=>({status:'complete'}),update:async()=>{}};
    inTab=async()=>({manualFields:[]});localRequest=async(path,method='GET',body)=>{calls.push({path,method,body});return {status:200,data:{id:'100',fields:{description:issue.url,attachment:[]}}};};
    s={destination:'jira',requester:'Денис Мезенцев'};
    prepared={projectId:'10',typeId:'7',payload:{fields:{summary:issue.subject,description:issue.jiraDescription}},manualFields:['Разработчик'],limit:1024};`,ctx);
  return ctx;
}
test('missing developer and unavailable fields retain known data without invented values',()=>{
  const plan=C.localPayload({id:'7',fields:{summary:{},description:{schema:{type:'string'}},customfield_10401:{name:'Разработчик',required:true}}},{date:'2026-12-21',localDeadline:'duedate',requester:'Денис Мезенцев',localPriority:'Unknown'},'body',{},'Task [22334]');
  assert.equal(plan.fields.summary,'Task [22334]');assert.equal(plan.fields.description,'body');assert.equal(plan.fields.customfield_10401,undefined);
  for(const name of ['Разработчик','Срок: 2026-12-21','Постановщик: Денис Мезенцев','Приоритет: Unknown'])assert(plan.manualFields.includes(name));
});
test('required fields with explicit server defaults can still be filled',()=>{
  const plan=C.localPayload({id:'7',fields:{summary:{},description:{},duedate:{},reporter:{},customfield_1:{name:'Team',required:true,defaultValue:{id:'1'}}}},{localDeadline:'duedate',date:'2026-12-21'},'body',{name:'denis'},'Title');
  assert.deepEqual(plan.fields.customfield_1,{id:'1'});assert(!plan.manualFields.includes('Team'));
});
test('manual handoff opens a form and makes no issue POST or PUT',async()=>{
  const ctx=context();await vm.runInContext('transferLocal(s,files,prepared)',ctx);
  assert.equal(vm.runInContext('job.stage',ctx),'manual');assert.equal(vm.runInContext('job.manual',ctx),true);
  const tab=vm.runInContext('tabs[0]',ctx);assert(tab.active);assert.match(tab.url,/CreateIssue!default.jspa\?pid=10&issuetype=7/);
  assert.equal(vm.runInContext('calls.filter(c=>c.method!=="GET").length',ctx),0);
});
test('retry while the form is unsaved focuses it instead of creating another form or task',async()=>{
  const ctx=context();await vm.runInContext('transferLocal(s,files,prepared)',ctx);
  vm.runInContext('findExisting=async()=>null;',ctx);await vm.runInContext('resumeLocalForm(s)',ctx);
  assert.equal(vm.runInContext('tabs.length',ctx),1);assert.equal(vm.runInContext('job.stage',ctx),'manual');
  assert.equal(vm.runInContext('calls.filter(c=>c.method!=="GET").length',ctx),0);
});
test('after saving the manual issue only attachments are checked; user fields are never overwritten',async()=>{
  const ctx=context();await vm.runInContext('transferLocal(s,files,prepared)',ctx);
  vm.runInContext("findExisting=async()=>({key:'KIS-999',url:'http://jira.oblteh:8080/browse/KIS-999'});",ctx);
  await vm.runInContext('resumeLocalForm(s)',ctx);
  assert.equal(vm.runInContext('job.stage',ctx),'done');assert.equal(vm.runInContext('job.localKey',ctx),'KIS-999');
  assert.equal(vm.runInContext('calls.filter(c=>c.method!=="GET").length',ctx),0);
});
test('failed search during manual recovery never creates a second task',async()=>{
  const ctx=context();await vm.runInContext('transferLocal(s,files,prepared)',ctx);
  vm.runInContext("findExisting=async()=>{throw Error('HTTP 500');};",ctx);
  await assert.rejects(vm.runInContext('resumeLocalForm(s)',ctx),/HTTP 500/);assert.equal(vm.runInContext('tabs.length',ctx),1);
});
test('server field validation switches to manual form after a definitive 400 rejection',async()=>{
  const ctx=context();vm.runInContext("prepared.manualFields=[];localRequest=async(path,method)=>{calls.push({path,method});return {status:400,data:{errors:{customfield_10401:'Разработчик обязателен'}}};};",ctx);
  await vm.runInContext('transferLocal(s,files,prepared)',ctx);
  assert.equal(vm.runInContext('calls.filter(c=>c.method==="POST").length',ctx),1);assert.equal(vm.runInContext('job.stage',ctx),'manual');
});
test('uncertain 500 creation never opens a second creation form',async()=>{
  const ctx=context();vm.runInContext("prepared.manualFields=[];localRequest=async()=>({status:500,data:{errorMessages:['server error']}});",ctx);
  await assert.rejects(vm.runInContext('transferLocal(s,files,prepared)',ctx),/server error/);
  assert.equal(vm.runInContext('job.stage',ctx),'sending');assert.equal(vm.runInContext('tabs.length',ctx),0);
});
test('manual recovery refuses mismatched source and never writes an unrelated issue',async()=>{
  const ctx=context();await vm.runInContext('transferLocal(s,files,prepared)',ctx);
  vm.runInContext("findExisting=async()=>({key:'KIS-999'});localRequest=async()=>({status:200,data:{fields:{description:'unrelated'}}});",ctx);
  await assert.rejects(vm.runInContext('resumeLocalForm(s)',ctx),/нет ссылки/);assert.equal(vm.runInContext('job.localKey',ctx),undefined);
});
test('form filling keeps unknown developer blank and never submits the form',async()=>{
  const ctx=context();vm.runInContext(`
    const field=(id,value='')=>({id,value,tagName:'INPUT',type:'text',offsetParent:{},dispatchEvent:()=>{},getAttribute:()=>''});
    form={dataset:{},elements:[],querySelectorAll:()=>[],prepend:()=>{},submit:()=>{throw Error('must not submit');}};
    nodes={summary:field('summary'),description:field('description'),customfield_10401:field('customfield_10401'),duedate:field('duedate')};
    nodes.summary.form=form;document.getElementById=id=>nodes[id];document.querySelector=()=>null;
    document.createElement=()=>({style:{},append:()=>{}});getComputedStyle=()=>({display:'block'});Event=class{};
    location={origin:'http://jira.oblteh:8080'};
  `,ctx);
  const result=await vm.runInContext("Injected.fillLocalForm({date:'2026-12-21'},issue,prepared,[],'run-1')",ctx);
  assert.equal(vm.runInContext('nodes.summary.value',ctx),'Task [22334]');assert.equal(vm.runInContext('nodes.description.value',ctx),'Original description');
  assert.equal(vm.runInContext('nodes.customfield_10401.value',ctx),'');assert.equal(result.error,undefined);
});
async function repairContext(description=''){
  const ctx=context();ctx.remoteDescription=description;
  vm.runInContext("issue.jiraDescription+='\\n\\nПервоисточник: '+issue.url;",ctx);
  await vm.runInContext('transferLocal(s,files,prepared)',ctx);
  vm.runInContext(`API.tabs.get=async()=>({status:'complete',url:'http://jira.oblteh:8080/browse/KIS-999'});
    findExisting=async()=>({key:'KIS-999',url:'http://jira.oblteh:8080/browse/KIS-999'});
    localRequest=async(path,method='GET',body)=>{
      calls.push({path,method,body});
      if(method==='PUT'){remoteDescription=body.fields.description;if(globalThis.losePut){losePut=false;throw Error('response lost');}return {status:204};}
      return {status:200,data:{fields:{summary:'Task [22334]',description:remoteDescription,attachment:[]}}};
    };`,ctx);return ctx;
}
test('a blank description in the confirmed manual task is repaired using description-only PUT',async()=>{
  const ctx=await repairContext();await vm.runInContext('resumeLocalForm(s)',ctx);
  assert.equal(vm.runInContext('job.stage',ctx),'done');
  const changes=vm.runInContext('calls.filter(c=>c.method!=="GET")',ctx);
  assert.equal(changes.length,1);assert.equal(changes[0].method,'PUT');assert.deepEqual(Object.keys(changes[0].body.fields),['description']);
  assert.match(ctx.remoteDescription,/Original description/);assert.match(ctx.remoteDescription,/Первоисточник:/);
});
test('manual text without a source link is preserved and the link is appended',async()=>{
  const ctx=await repairContext('User-edited text');await vm.runInContext('resumeLocalForm(s)',ctx);
  assert.equal(ctx.remoteDescription,'User-edited text\n\nПервоисточник: https://jira.mos.social/browse/X-22334');
});
test('an unrelated tab never authorizes repair of a blank task with the same number',async()=>{
  const ctx=await repairContext();vm.runInContext("API.tabs.get=async()=>({url:'http://jira.oblteh:8080/browse/KIS-1'});",ctx);
  await assert.rejects(vm.runInContext('resumeLocalForm(s)',ctx),/не подтверждена/);
  assert.equal(vm.runInContext('calls.filter(c=>c.method!=="GET").length',ctx),0);
});
test('mismatched suffix or a conflicting source blocks automatic description repair',async()=>{
  for(const mode of ['number','source']){
    const ctx=await repairContext(mode==='source'?'Первоисточник: https://jira.mos.social/browse/X-11111':'');
    if(mode==='number')vm.runInContext("job.manualIssue.subject='Task [11111]';",ctx);
    await assert.rejects(vm.runInContext('resumeLocalForm(s)',ctx),mode==='number'?/Номер Jira/:/другой первоисточник/);
    assert.equal(vm.runInContext('calls.filter(c=>c.method!=="GET").length',ctx),0);
  }
});
test('lost repair response resumes the same task without POST or repeated field updates',async()=>{
  const ctx=await repairContext();ctx.losePut=true;
  await assert.rejects(vm.runInContext('resumeLocalForm(s)',ctx),/response lost/);
  assert.equal(vm.runInContext('job.localKey',ctx),'KIS-999');
  await vm.runInContext('resumeLocalForm(s)',ctx);
  assert.equal(vm.runInContext('job.stage',ctx),'done');assert.equal(vm.runInContext('calls.filter(c=>c.method!=="GET").length',ctx),1);
});
test('the description Text control is selected before filling a hidden rich text backing field',async()=>{
  const ctx=context();vm.runInContext(`
    clicks=0;form={dataset:{},elements:[],querySelectorAll:()=>[],prepend:()=>{}};
    const field=(id)=>({id,value:'',tagName:'TEXTAREA',type:'textarea',offsetParent:{},dispatchEvent:()=>{},getAttribute:()=>''});
    nodes={summary:field('summary'),description:field('description')};nodes.summary.form=form;
    nodes.description.offsetParent=null;nodes.description.parentElement={parentElement:form,querySelectorAll:()=>[{textContent:'Текст',offsetParent:{},click:()=>{clicks++;nodes.description.offsetParent={};}}]};
    document.getElementById=id=>nodes[id];document.querySelector=()=>null;document.createElement=()=>({style:{},append:()=>{}});
    getComputedStyle=e=>({display:e.offsetParent?'block':'none'});Event=class{};location={origin:'http://jira.oblteh:8080'};
  `,ctx);
  const result=await vm.runInContext("Injected.fillLocalForm({},issue,prepared,[],'run-1')",ctx);
  assert.equal(result.error,undefined);assert.equal(vm.runInContext('clicks',ctx),1);assert.equal(vm.runInContext('nodes.description.value',ctx),'Original description');
});
