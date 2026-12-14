// Refresh and update orchestration. Loaded in the invisible engine before app.js.
function reportSkippedPages() {
  if(job?.skippedPages?.length)log($('status').textContent+' Предупреждение: не сохранены MHTML-архивы ('+job.skippedPages.length+'): '+job.skippedPages.map(p=>p.url).join('; ')+'. Остальные файлы перенесены.');
}
async function findExisting(s,hint) {
  const number=C.issueIdentity(issue.subject)?.number;if(!number)throw Error('Не найден номер Jira в конце названия.');
  let candidates=[];
  if(s.destination==='jira') {
    let start=0;
    for(let page=0;page<200;page++) {
      const jql='project = KIS AND summary ~ "'+number+'" ORDER BY key ASC';
      const data=localData(await localRequest('/rest/api/2/search?'+new URLSearchParams({jql,startAt:String(start),maxResults:'100',fields:'summary,description'})));
      if(!Array.isArray(data.issues)||!Number.isFinite(data.total))throw Error('Локальная Jira не подтвердила полноту поиска. Новая задача не создаётся.');
      candidates.push(...data.issues.map(i=>({key:i.key,subject:i.fields.summary,description:i.fields.description,url:LOCAL+'/browse/'+i.key})));
      start+=data.issues.length;
      if(start>=data.total)break;
      if(!data.issues.length||page===199)throw Error('Не удалось проверить все результаты Jira. Новая задача не создаётся.');
    }
    if(hint?.result?.startsWith(LOCAL+'/browse/')) {
      const key=new URL(hint.result).pathname.split('/').pop();
      if(/^KIS-\d+$/.test(key)){
        const response=await localRequest('/rest/api/2/issue/'+key+'?fields=summary,description');
        if(response.status===200&&response.data?.fields)candidates.push({key,subject:response.data.fields.summary,description:response.data.fields.description,url:LOCAL+'/browse/'+key});
        else if(response.status!==404)localData(response);
      }
    }
  }else {
    const tab=await tabFor(s.redmine+'/issues',true);
    candidates=await inTab(tab.id,'searchRedmine',[s,number]);
  }
  return C.pickExisting(candidates,issue.subject,issue.url);
}
async function versionFiles(files) {
  const names={};const result=[];
  for(const file of files){
    const bytes=await crypto.subtle.digest('SHA-256',await file.blob.arrayBuffer());
    const hash=[...new Uint8Array(bytes)].map(b=>b.toString(16).padStart(2,'0')).join('');
    const name=C.versionedFileName(file.name,hash);names[file.name]=name;
    result.push({...file,name,hash});
  }
  for(const field of ['description','jiraDescription'])if(typeof issue[field]==='string'){
    // Only attachment image references are renamed; prose and external URLs stay intact.
    issue[field]=issue[field].replace(/!([^!\n]+)!/g,(whole,body)=>{
      for(const [oldName,newName] of Object.entries(names))if(body.includes(oldName))return '!'+body.replace(oldName,newName)+'!';
      return whole;
    });
  }
  for(const url of Object.keys(issue.imageNames))if(names[issue.imageNames[url]])issue.imageNames[url]=names[issue.imageNames[url]];
  return result;
}
async function prepareLocalUpdate(s,key) {
  if(!issue.jiraDescription)throw Error(issue.jiraError||'Прочитайте исходную Jira заново.');
  const meta=localData(await localRequest('/rest/api/2/issue/'+key+'/editmeta'));
  const me=localData(await localRequest('/rest/api/2/myself'));
  let reporter={};try{reporter=await localReporter(s.requester,me);}catch(e){log('Постановщик будет выбран вручную: '+e.message);}
  const plan=C.localUpdatePayload(meta.fields||{},s,issue.jiraDescription,reporter,issue.subject);
  const payload={fields:plan.fields};
  const limit=localData(await localRequest('/rest/api/2/attachment/meta'));
  if(!limit.enabled)plan.manualFields.push('Вложения: загрузка на сервере отключена');
  const deadlineKey=Object.keys(payload.fields).find(k=>k===s.localDeadline||meta.fields[k]?.name===s.localDeadline);
  return {payload,manualFields:plan.manualFields,limit:limit.uploadLimit,attachmentsEnabled:limit.enabled,deadlineKey};
}
async function prepareLocalForm(s,files,prepared) {
  // Persist the handoff before opening a form. No issue POST/PUT is made here.
  prepared.existing=!!job.localKey;
  job.manual=true;job.manualSettings=s;job.manualIssue=structuredClone(issue);job.manualPrepared=prepared;
  job.manualFileNames=[];job.stage='manual';
  for(const file of files){
    await fileStore(job.id+':manual:'+file.name,file);
    await download(file.blob,file.name); // Match the hashed names used in the description.
    job.manualFileNames.push(file.name);
  }
  await save();
  let url=LOCAL+'/secure/CreateIssue!default.jspa';
  if(job.localKey){
    const current=localData(await localRequest('/rest/api/2/issue/'+job.localKey+'?fields=description'));
    if(!/^\d+$/.test(String(current.id)))throw Error('Не получен ID существующей задачи для формы редактирования.');
    url=LOCAL+'/secure/EditIssue!default.jspa?id='+current.id;
  }else{
    const params=new URLSearchParams();if(prepared.projectId)params.set('pid',prepared.projectId);if(prepared.typeId)params.set('issuetype',prepared.typeId);
    url+='?'+params;
  }
  const tab=await API.tabs.create({url,active:true});job.manualTabId=tab.id;job.result=url;await save();
  for(let i=0;i<120;i++){if((await API.tabs.get(tab.id)).status==='complete')break;await sleep(250);}
  const encoded=[];
  for(const file of files)if(prepared.attachmentsEnabled!==false&&(!prepared.limit||file.blob.size<=prepared.limit))encoded.push({name:file.name,type:file.blob.type,data:await blobData(file.blob)});
  const result=await inTab(tab.id,'fillLocalForm',[s,issue,prepared,encoded,job.id]);
  job.manualWarnings=[...new Set([...(prepared.manualFields||[]),...(result.manualFields||[])])];await save();
  log('Форма Jira подготовлена без отправки. Проверьте и заполните вручную: '+job.manualWarnings.join('; ')+'. Сохраните форму в Jira, затем нажмите «Проверить сохранённую задачу». Файлы также сохранены в Загрузки/Jira-Redmine/'+issue.key+'.');
}
async function resumeLocalForm(s) {
  if(s.destination!=='jira'||C.destinationOf(job)!=='jira'||job.source!==issue.url)throw Error('Сначала завершите или сбросьте предыдущую ручную форму Jira.');
  const original=job.manualSettings||s;
  const target=await findExisting(original,job);
  if(!target){
    if(job.manualTabId){try{await API.tabs.update(job.manualTabId,{active:true});}catch{log('Форма закрыта. Проверьте Jira перед сбросом и повторным переносом. Файлы сохранены в загрузках.');return;}}
    log('Задача ещё не найдена в Jira. Заполните оставшиеся поля и сохраните подготовленную форму. Повторное создание не запускается.');return;
  }
  const actual=localData(await localRequest('/rest/api/2/issue/'+target.key+'?fields=description,summary'));
  if(!actual.fields?.description?.includes(job.source)){
    let owned=job.localKey===target.key;
    if(!owned&&job.manualTabId){
      try{
        const tab=await API.tabs.get(job.manualTabId),url=new URL(tab.url);
        const key=url.pathname.match(/^\/(?:browse\/|projects\/KIS\/issues\/)(KIS-\d+)\/?$/)?.[1];
        owned=url.origin===LOCAL&&key===target.key;
      }catch{}
    }
    if(!owned)throw Error('В найденной задаче нет ссылки на исходную Jira. Нужна проверка: задача не подтверждена вкладкой ручного создания.');
    if(C.issueIdentity(actual.fields?.summary)?.number!==C.issueIdentity(job.manualIssue?.subject)?.number)throw Error('Номер Jira в найденной задаче изменился. Описание не заменено.');
    if(actual.fields.description!=null&&typeof actual.fields.description!=='string')throw Error('Описание Jira имеет неподдерживаемый формат. Заполните его вручную.');
    const old=actual.fields.description||'';
    C.pickExisting([{key:target.key,subject:actual.fields.summary,description:old}],job.manualIssue.subject,job.source);
    const description=old.trim()?old+'\n\nПервоисточник: '+job.source:job.manualIssue.jiraDescription;
    if(!description?.includes(job.source))throw Error('Не найдено сохранённое описание с первоисточником. Перечитайте исходную задачу после завершения текущего переноса.');
    // Pin the confirmed task before PUT so a lost response can never lead to a new issue.
    job.localKey=target.key;job.result=target.url;await save();
    log(old.trim()?'Добавляю первоисточник, сохраняя введённое вами описание…':'Восстанавливаю пустое описание из сохранённой постановки Jira…');
    const response=await localRequest('/rest/api/2/issue/'+target.key,'PUT',{fields:{description}});
    if(response.status!==204)localData(response);
    const checked=localData(await localRequest('/rest/api/2/issue/'+target.key+'?fields=description'));
    if(checked.fields?.description!==description)throw Error('Описание не подтверждено сервером. Задача уже известна; повторное создание не запускается.');
    job.manualIssue.jiraDescription=description;await save();
  }
  const files=[];
  for(const name of job.manualFileNames||[]){const file=await fileStore(job.id+':manual:'+name);if(!file)throw Error('Не найден сохранённый файл '+name+'. Он также находится в загрузках.');files.push(file);}
  if(job.manualPrepared?.attachmentsEnabled===false){log('Задача найдена, но вложения на сервере отключены. Файлы сохранены в загрузках; обратитесь к администратору Jira.');return;}
  issue=structuredClone(job.manualIssue);job.localKey=target.key;job.result=target.url;job.mode='manual';job.stage='uploading';await save();
  // Only attach missing files. Keep every field the user edited in the form.
  const allowed=files.filter(file=>!job.manualPrepared?.limit||file.blob.size<=job.manualPrepared.limit);
  await transferLocal(original,allowed,{limit:job.manualPrepared?.limit});
  if(allowed.length!==files.length)log($('status').textContent+' Файлы сверх лимита Jira остались только в загрузках: '+files.filter(f=>!allowed.includes(f)).map(f=>f.name).join('; '));
  if(job.stage==='done')reportSkippedPages();
}
async function updateRedmine(s,files,target) {
  const canonical=C.redmineIssue(target.url);if(!canonical)throw Error('Не распознан адрес существующей задачи Redmine.');
  target={...target,...canonical};
  const encoded=[];
  for(const file of files){if(file.blob.size>50*1024*1024)throw Error('Файл больше 50 МБ: '+file.name);encoded.push({name:file.name,type:file.blob.type,data:await blobData(file.blob)});}
  const tab=await tabFor(target.url,true);
  job.stage='updating';job.result=target.url;job.target=target;await save();
  log('Обновляю существующую задачу Redmine №'+target.id+'…');
  const result=await inTab(tab.id,'updateRedmine',[s,issue,encoded,target]);
  if(!result.ok)throw Error(result.message||'Обновление Redmine не подтверждено. Повторите перенос: новая задача не будет создана.');
  job.stage='done';await save();await recordCompletion();
  log('Задача Redmine №'+target.id+' обновлена. Описание, срок, постановщик и вложения проверены. Статус и исполнитель сохранены.');
}
async function recoverRedmine(s) {
  // An uncertain POST is never repeated here, even if the lookup fails or is empty.
  if(!job||C.destinationOf(job)!=='redmine'||job.source!==issue.url||s.destination!=='redmine')throw Error('Сначала проверьте предыдущий перенос в выбранной ранее системе.');
  if(job.fingerprint){const original=JSON.parse(job.fingerprint).s;if(original)s={...original,redmine:C.redmineBase(original.redmine)};}
  log('Ответ Redmine не подтверждён. Проверяю созданную задачу по конечному номеру…');
  const target=await findExisting(s,job);
  if(!target)throw Error('Создание не подтверждено: задача не найдена. Повторная отправка заблокирована. Проверьте Redmine вручную.');
  job.result=target.url;job.target=target;job.stage='preparing';job.mode='update';await save();
  log('Задача Redmine №'+target.id+' найдена. Нажмите «Перенести / обновить», чтобы проверить и актуализировать её данные и файлы.');
}
async function transfer() {
  const s=settings();if(!issue||issue.key!==s.jira.key)throw Error('Сначала прочитайте эту задачу.');
  if(job?.manual&&job.stage!=='done')return resumeLocalForm(s);
  if(job?.stage==='sending'){
    if(C.destinationOf(job)==='redmine'&&s.destination==='redmine')return recoverRedmine(s);
    throw Error('Сначала проверьте результат предыдущего создания в системе назначения.');
  }
  const pending=job&&['uploading','updating'].includes(job.stage);
  if(pending&&(job.source!==issue.url||C.destinationOf(job)!==s.destination))throw Error('Сначала завершите предыдущий перенос в выбранной ранее системе.');
  if(pending&&!job.sourceIssue){job.sourceIssue=structuredClone(issue);if(job.localKey&&!job.mode)job.mode='update';}
  const hint=job?.source===issue.url&&C.destinationOf(job)===s.destination?job:(await API.storage.local.get('completions')).completions?.[C.completionKey(issue.url,s.destination)];
  if(pending&&job.sourceIssue){issue=structuredClone(job.sourceIssue);}
  else{log('Проверяю актуальную постановку в исходной Jira…');await read(true);}
  if(!s.requester)throw Error('Введите имя и фамилию постановщика.');
  const urls=[...new Set([...$('links').querySelectorAll('input:checked')].map(e=>e.value).concat($('extra').value.split(/\r?\n/).filter(s=>s.trim()).map(u=>C.webURL(u))))];
  if(!urls.includes(issue.url))urls.unshift(issue.url);
  const origins=[...new Set([...urls,...issue.images].map(u=>new URL(u).origin+'/*'))];
  if(!await API.permissions.contains({origins}))throw Error('После обновления появились страницы, к которым нет доступа. Проверьте список и нажмите «Перенести» ещё раз для выдачи разрешения.');
  const fingerprint=JSON.stringify({source:issue.url,description:issue.description,updated:issue.updated,images:issue.images,urls,s});
  if(pending&&job.fingerprint){const previous=JSON.parse(job.fingerprint);if(previous.s?.redmine){previous.s.redmine=C.redmineBase(previous.s.redmine);job.fingerprint=JSON.stringify(previous);}}
  if(pending&&job.fingerprint!==fingerprint)throw Error('Для продолжения верните прежние дату, настройки и список страниц.');
  let target=pending?(job.target||(job.localKey?{key:job.localKey,url:job.result,subject:issue.subject}:null)):null;
  if(!pending){
    log('Ищу задачу по конечному номеру ['+C.issueIdentity(issue.subject).number+'] в '+(s.destination==='jira'?'локальной Jira':'Redmine')+'…');
    target=await findExisting(s,hint);
    const retry=job?.stage==='preparing'&&job.fingerprint===fingerprint;
    job={id:retry?job.id:crypto.randomUUID(),downloads:retry?job.downloads:[],source:issue.url,destination:s.destination,fingerprint,sourceIssue:structuredClone(issue),stage:'preparing',target,mode:target?'update':'create',result:target?.url,localKey:target?.key};
  }
  await save();await API.storage.local.set({settings:s,extra:$('extra').value});
  let prepared;
  if(s.destination==='jira')prepared=target?await prepareLocalUpdate(s,target.key):await prepareLocal(s);
  const files=await versionFiles(await filesFor(s,urls));
  // Recheck after slow MHTML capture: another transfer could have completed meanwhile.
  if(!target&&!pending){target=await findExisting(s,hint);if(target){job.target=target;job.mode='update';job.result=target.url;job.localKey=target.key;if(s.destination==='jira')prepared=await prepareLocalUpdate(s,target.key);await save();}}
  if(s.destination==='jira'){
    prepared.payload.fields.description=issue.jiraDescription;
    job.localPrepared=prepared;await save();
    await transferLocal(s,files,prepared);if(job.stage==='done')reportSkippedPages();return;
  }
  if(target){await updateRedmine(s,files,target);reportSkippedPages();return;}
  await createRedmine(s,files);if(job.stage==='done')reportSkippedPages();
}
