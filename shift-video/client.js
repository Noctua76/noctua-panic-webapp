/* Guard-initiated capture; microphone is optional and default-off. Plain video and unwrapped device keys are never persisted. */
(function(root){'use strict';
 const CHUNK=6*1024*1024,encoder=new TextEncoder();
 const sleep=ms=>new Promise(r=>setTimeout(r,ms));
 const identityOf=s=>s?.guard?.access_mode==='read_only'?null:{guardId:Number(s?.guard?.id),siteId:Number(s?.guard?.site_id),sessionId:Number(s?.session?.id)};
 const companyOf=s=>Number(s?.guard?.company_id||s?.company_id)||null;
 const monotonic=()=>root.performance?.now?.()??Date.now();
 const ownerKey=i=>i&&[i.guardId,i.siteId,i.sessionId].every(n=>Number.isSafeInteger(n)&&n>0)?[i.guardId,i.siteId,i.sessionId].join(':'):null;
 const mimeType=(Recorder,audio=false)=>(audio?['video/mp4;codecs=avc1.42E01E,mp4a.40.2','video/webm;codecs=vp8,opus','video/mp4','video/webm']:['video/mp4;codecs=avc1.42E01E','video/mp4','video/webm;codecs=vp8','video/webm']).find(t=>Recorder.isTypeSupported(t))||null;
 const hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
 const aad=(record,index)=>encoder.encode(JSON.stringify({version:1,identity:record.identity,index}));
 async function importKey(value){const raw=Uint8Array.from(atob(value),c=>c.charCodeAt(0));try{return await crypto.subtle.importKey('raw',raw,{name:'AES-GCM'},false,['encrypt','decrypt']);}finally{raw.fill(0);}}
 class VideoQueue{
  constructor({indexedDB=root.indexedDB,name='aegis-shift-video-sealed-v1'}={}){this.idb=indexedDB;this.name=name;this.promise=null;}
  open(){if(!this.promise)this.promise=new Promise((ok,no)=>{const r=this.idb.open(this.name,1);r.onupgradeneeded=()=>{r.result.createObjectStore('captures',{keyPath:'id'});r.result.createObjectStore('chunks',{keyPath:['id','index']});};r.onsuccess=()=>ok(r.result);r.onerror=()=>{this.promise=null;no(Error('VIDEO_LOCAL_STORAGE_UNAVAILABLE'));};r.onblocked=()=>no(Error('VIDEO_LOCAL_STORAGE_BLOCKED'));});return this.promise;}
  async transaction(names,mode,work){const db=await this.open();return new Promise((ok,no)=>{const tx=db.transaction(names,mode);let value;try{value=work(tx);}catch(e){tx.abort();no(e);return;}tx.oncomplete=()=>ok(value?.result);tx.onabort=tx.onerror=()=>no(Error('VIDEO_LOCAL_STORAGE_FULL_OR_UNAVAILABLE'));});}
  put(record){return this.transaction(['captures'],'readwrite',t=>t.objectStore('captures').put(record));}
  reserve(record){return this.transaction(['captures'],'readwrite',t=>t.objectStore('captures').add(record));}
  list(){return this.transaction(['captures'],'readonly',t=>t.objectStore('captures').getAll());}
  chunks(id){return this.transaction(['chunks'],'readonly',t=>t.objectStore('chunks').getAll(IDBKeyRange.bound([id,0],[id,Number.MAX_SAFE_INTEGER])));}
  async add(record,index,blob,key){const iv=crypto.getRandomValues(new Uint8Array(12));const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(record,index)},key,await blob.arrayBuffer());await this.transaction(['captures','chunks'],'readwrite',t=>{t.objectStore('chunks').add({id:record.id,index,iv,cipher});t.objectStore('captures').put(record);});}
  async clearChunks(id){await this.transaction(['chunks'],'readwrite',t=>t.objectStore('chunks').delete(IDBKeyRange.bound([id,0],[id,Number.MAX_SAFE_INTEGER])));}
  async remove(id){await this.clearChunks(id);await this.transaction(['captures'],'readwrite',t=>t.objectStore('captures').delete(id));}
 }
 class CaptureController{
  constructor({baseUrl,getSession,getToken,container,queue=new VideoQueue(),fetcher=root.fetch.bind(root),livekit=root.LivekitClient}={}){Object.assign(this,{baseUrl,getSession,getToken,container,queue,fetcher,livekit});this.identity=identityOf(getSession());this.owner=ownerKey(this.identity);this.token=getToken();this.current=null;this.key=null;this.stream=null;this.recorder=null;this.room=null;this.connected=false;this.sequence=0;this.bytes=0;this.write=Promise.resolve();this.uploading=false;this.invalid=false;this.destroyed=false;this.requests=new Set();this.jobs=new Map();this.generation=0;this.preparation=null;this.preparing=null;this.preparationClientId=crypto.randomUUID();this.companyId=companyOf(getSession());}
  valid(){return !this.destroyed&&!this.invalid&&this.owner&&Boolean(this.token)&&ownerKey(identityOf(this.getSession()))===this.owner&&this.getToken()===this.token&&(!companyOf(this.getSession())||!this.companyId||companyOf(this.getSession())===this.companyId);}
  async api(path,{method='GET',body,headers={}}={}){if(!this.valid())throw Error('VIDEO_SESSION_CHANGED');const ctrl=new AbortController();this.requests.add(ctrl);const timeout=setTimeout(()=>ctrl.abort(),25000);try{const r=await this.fetcher(this.baseUrl+path,{method,headers:{Authorization:'Bearer '+this.token,...(body&&!(body instanceof Blob)&&!(body instanceof ArrayBuffer)?{'Content-Type':'application/json'}:{}),...headers},body:body&&!(body instanceof Blob)&&!(body instanceof ArrayBuffer)?JSON.stringify(body):body,signal:ctrl.signal,cache:'no-store'});const data=await r.json().catch(()=>({}));if(!this.valid())throw Error('VIDEO_SESSION_CHANGED');if([401,403].includes(r.status)&&!['VIDEO_FEATURE_DISABLED','VIDEO_PREVIEW_FORBIDDEN','VIDEO_AUDIO_NOT_ALLOWED'].includes(data.code))this.invalidate('Η πρόσβαση βίντεο έληξε. Απαιτείται νέα σύνδεση.');if(!r.ok){const e=Error(data.code||'VIDEO_REQUEST_FAILED');e.status=r.status;throw e;}return data;}finally{clearTimeout(timeout);this.requests.delete(ctrl);}}
  node(id){return this.container.querySelector('[data-video="'+id+'"]');}
  status(text){this.node('status').textContent=text+(this.audioWarning?' · '+this.audioWarning:'');}
  async init(){if(!this.owner)return;this.container.hidden=false;this.node('live').addEventListener('click',()=>void this.start('LIVE'));this.node('record').addEventListener('click',()=>void this.start('RECORD'));this.node('stop').addEventListener('click',()=>void this.stop('STOPPED'));this.node('listen')?.addEventListener('click',()=>{void this.node('voice-audio')?.play().catch(()=>this.status('Πατήστε την αναπαραγωγή για ακρόαση επόπτη.'));});this.node('retry').addEventListener('click',()=>{void this.resume();if(!this.current)void this.prepareOffline();});
   this.offline=()=>{this.connectionLost();void this.room?.disconnect();if(this.recorder?.state==='recording')this.status('Εγγραφή στη συσκευή · εκτός μετάδοσης');else if(!this.current)this.status(this.prepared()?'Έτοιμο για offline εγγραφή στη συγκεκριμένη βάρδια.':this.unpreparedMessage());this.controls();};this.online=()=>{if(this.recorder?.state==='recording'){if(this.current?.mode==='LIVE')void this.connect();else void this.sendState('RECORDING').catch(()=>{});}else{void this.resume();if(!this.current)void this.prepareOffline();}this.controls();};this.transition=()=>{if(!this.valid())this.invalidate('Η συνεδρία άλλαξε. Η κάμερα τερματίστηκε.');};this.visibility=()=>{if(document.visibilityState==='visible'&&this.recorder&&this.recorder.state!=='inactive'&&this.stream?.getVideoTracks().some(t=>t.readyState==='ended'||t.muted))void this.stop('INTERRUPTED');};this.pagehide=()=>{void this.stop('INTERRUPTED');this.stopTracks();};
   root.addEventListener('offline',this.offline);root.addEventListener('online',this.online);root.addEventListener('storage',this.transition);root.addEventListener('pagehide',this.pagehide);document.addEventListener('visibilitychange',this.visibility);
   try{const r=await this.api('/guard/shift-report-video/config');this.config=r.config;if(!r.config.enabled){this.status('Το βίντεο δεν έχει ενεργοποιηθεί για την εταιρεία.');this.controls();return;}if(this.node('audio-option'))this.node('audio-option').hidden=!r.config.audio_enabled;if(this.node('voice-notice'))this.node('voice-notice').hidden=!(r.config.voice_enabled&&r.config.capabilities?.records_conversation);if(this.node('microphone'))this.node('microphone').checked=false;this.node('limits').textContent=`Εικόνα · προαιρετικό μικρόφωνο μόνο με επιλογή σας · έως ${r.config.max_duration_seconds} δευτ. / ${Math.round(r.config.max_bytes/1048576)} MiB · ${r.config.retention_hours?'διαθέσιμο 24 ώρες μετά την ολοκλήρωση upload':'διατήρηση '+r.config.retention_days+' ημερών'}.`;this.status('Έτοιμο για λήψη · η κάμερα ξεκινά μόνο με επιλογή σας.');await this.recover();if(!this.current)await this.prepareOffline();this.controls();this.retryTimer=setInterval(()=>{if(!this.valid()){this.transition();return;}if(!this.recorder||this.recorder.state==='inactive')void this.resume();},15000);}catch(e){this.status(e.message==='VIDEO_PREVIEW_FORBIDDEN'?'Το βίντεο δεν είναι διαθέσιμο σε πρόσβαση μόνο για προβολή.':'Το βίντεο δεν είναι διαθέσιμο. Η αναφορά και οι φωτογραφίες λειτουργούν κανονικά.');this.controls();}}
  controls(){const recording=this.recorder&&this.recorder.state!=='inactive',disabled=!this.config?.enabled||!this.valid()||!!this.current||this.starting;this.node('live').disabled=disabled||!this.config?.live_enabled||navigator.onLine===false;this.node('record').disabled=disabled;this.node('stop').disabled=!recording;this.node('retry').disabled=!this.valid()||recording;this.node('preview').hidden=!this.stream;if(this.node('microphone'))this.node('microphone').disabled=disabled||!this.config?.audio_enabled;this.audioIndicator();}
  async prepareConversationAudio(){
   const Context=root.AudioContext||root.webkitAudioContext;
   if(!Context)return null;
   let context;
   try{
    context=new Context();
    const destination=context.createMediaStreamDestination();
    await Promise.race([context.resume(),sleep(1000)]);
    if(context.state!=='running')throw Error('VIDEO_AUDIO_CONTEXT_UNAVAILABLE');
    // Keep silent samples flowing when both microphones are absent.
    // MediaRecorder still needs audio timestamps while recording off-air.
    const silence=context.createConstantSource();
    silence.offset.value=0;
    silence.connect(destination);
    silence.start();
    return {context,destination,silence};
   }catch{
    if(context&&context.state!=='closed')void context.close().catch(()=>{});
    return null;
   }
  }
  addRecordingAudio(track){
   const {context,destination}=this.conversationAudio;
   const source=context.createMediaStreamSource(new MediaStream([track]));
   const gain=context.createGain();
   gain.gain.value=0.48;
   source.connect(gain).connect(destination);
   return ()=>{source.disconnect();gain.disconnect();};
  }
  closeConversationAudio(){
   const mixer=this.conversationAudio;
   this.conversationAudio=null;
   if(!mixer)return;
   mixer.context.onstatechange=null;
   mixer.detachMicrophone?.();
   mixer.silence?.stop();
   mixer.silence?.disconnect();
   for(const track of mixer.destination.stream.getTracks())track.stop();
   if(mixer.context.state!=='closed')void mixer.context.close().catch(()=>{});
  }
  stopVoiceAudio(track=null){
   if(track&&this.remoteVoiceTrack!==track)return;
   const previous=this.remoteVoiceTrack;
   this.remoteVoiceTrack=null;
   this.detachRecordedVoice?.();
   this.detachRecordedVoice=null;
   const player=this.node('voice-audio');
   if(player&&previous){previous.detach(player);player.pause();player.srcObject=null;}
   if(this.node('voice-playback'))this.node('voice-playback').hidden=true;
   this.audioIndicator();
  }
  receiveVoice(track,participant){
   if(track.kind!=='audio'||!participant.identity.startsWith('viewer-')
     ||this.recorder?.state!=='recording'||this.conversationAudio?.context.state!=='running'||this.networkGap||this.audioFailed
     ||this.remoteVoiceTrack===track)return;
   this.stopVoiceAudio();
   try{this.detachRecordedVoice=this.addRecordingAudio(track.mediaStreamTrack);}
   catch{this.handleAudioFailure();return;}
   this.remoteVoiceTrack=track;
   const player=this.node('voice-audio');
   if(player){track.attach(player);void player.play().catch(()=>this.status('Πατήστε Ακρόαση επόπτη για να επιτραπεί ο ήχος.'));}
   if(this.node('voice-playback'))this.node('voice-playback').hidden=false;
   this.audioIndicator();
  }
  voiceStatus(c){if(this.node('speaker'))this.node('speaker').textContent=c.voice_active?'Μιλά ο/η '+c.voice_admin_name:'Κανένας διαχειριστής δεν έχει ενεργό μικρόφωνο';}
  audioIndicator(){
   const node=this.node('audio-status');
   if(!node)return;
   const recording=this.recorder?.state==='recording';
   const microphone=recording&&this.stream?.getAudioTracks?.().some(t=>t.readyState==='live'&&t.enabled);
   const voice=this.conversationAudio?.context.state==='running';
   if(recording&&this.audioFailed){node.textContent='Αστοχία ήχου · η εικόνα συνεχίζεται · η ομιλία διαχειριστή έχει ανασταλεί.';return;}
   if(recording&&this.networkGap){node.textContent='Εκτός σύνδεσης · τοπική εγγραφή · η συνομιλία έχει διακοπεί.';return;}
   node.textContent=recording&&voice
    ?(this.remoteVoiceTrack?'Καταγράφεται η φωνή του διαχειριστή':'Η φωνή του διαχειριστή καταγράφεται όταν μιλά')+(microphone?' · καταγράφεται και το μικρόφωνό σας':' · το μικρόφωνό σας είναι κλειστό')
    :microphone&&recording?'Μικρόφωνο ενεργό · καταγράφεται ήχος'
    :recording?'Μικρόφωνο κλειστό · καταγράφεται μόνο εικόνα'
    :'Μικρόφωνο κλειστό · ενεργοποιείται μόνο με δική σας επιλογή.';
  }
  recordingVoiceReady(){
   return this.connected&&!this.networkGap&&!this.audioFailed&&this.recorder?.state==='recording'&&
    this.conversationAudio?.context.state==='running';
  }
  audioOffset(){
   return Math.min(this.current.max_duration_seconds*1000,Math.max(0,Math.round(monotonic()-this.mediaStartedAt)));
  }
  updateAudioGap(reason,opening){
   const record=this.jobs.get(this.current?.id);
   if(!record||!this.current.voice_allowed||!Number.isFinite(this.mediaStartedAt))return;
   const gaps=record.audio_interruptions||[],offset=this.audioOffset();
   if(opening){
    if(gaps.some(gap=>gap.reason===reason&&gap.end_ms===null))return;
    // Leave room for an audio-mixer failure. Coalesce successive network outages at the cap.
    const capped=reason==='NETWORK'&&gaps.filter(gap=>gap.reason==='NETWORK').length>=15;
    const i=capped?gaps.findLastIndex(gap=>gap.reason===reason):-1;
    record.audio_interruptions=i<0?[...gaps,{reason,start_ms:offset,end_ms:null}]:
     gaps.map((gap,index)=>index===i?{...gap,end_ms:null}:gap);
   }else{
    record.audio_interruptions=gaps.map(gap=>gap.reason===reason&&gap.end_ms===null?{...gap,end_ms:offset}:gap);
   }
   const snapshot={...record};
   this.write=(this.write||Promise.resolve()).then(()=>this.queue.put(snapshot)).catch(()=>{});
  }
  connectionLost(){
   if(this.connected&&this.current?.voice_allowed&&!this.audioFailed){
    this.networkGap=true;
    this.updateAudioGap('NETWORK',true);
   }
   this.connected=false;
   this.stopVoiceAudio();
   if(this.recorder?.state==='recording')void this.sendState('RECORDING').catch(()=>{});
  }
  connectionRestored(){
   this.connected=true;
   if(this.networkGap){
    this.networkGap=false;
    this.updateAudioGap('NETWORK',false);
   }
   this.status('Ζωντανή μετάδοση · εγγραφή στη συσκευή');
   this.audioIndicator();
  }
  newRecord(c,localKey){
   return {id:c.id,owner:this.owner,identity:localKey.identity,session_id:c.session_id,mode:c.mode,
    audio_requested:c.mode==='LIVE'&&this.audioRequested,report_id:null,upload_deadline:c.upload_deadline,
    mime:null,bytes:0,chunks:0,recording:false,ready:false};
  }
  async reserveContinuation(parentId){
   const prepared=this.preparation;
   if(!this.prepared()||prepared.until<Date.now()+this.current.max_duration_seconds*1000)return;
   const record={...this.newRecord(prepared.capture,prepared),parentCaptureId:parentId,standby:true};
   try{await this.queue.reserve(record);}catch{return;}
   this.continuation={record,key:prepared.key};
   this.preparation=null;
   this.preparationClientId=crypto.randomUUID();
  }
  discardStandby(){
   const unused=this.continuation?.record;
   if(unused?.standby){this.continuation=null;void this.queue.remove(unused.id).catch(()=>{});}
  }
  startRecorder(record,stream,key){
   const limit=this.current.max_bytes;
   const recorder=new MediaRecorder(stream,{mimeType:mimeType(MediaRecorder,stream.getAudioTracks().length>0),
    videoBitsPerSecond:1000000,audioBitsPerSecond:64000});
   record.mime=recorder.mimeType.split(';')[0];
   recorder.addEventListener('dataavailable',event=>{
    if(!event.data.size)return;
    const index=record.chunks++;
    record.bytes+=event.data.size;
    if(record.bytes>limit){
     record.chunks--;record.bytes-=event.data.size;record.interrupted=true;
     void this.stop('INTERRUPTED','Η λήψη τερματίστηκε στο όριο μεγέθους.');return;
    }
    const snapshot={...record};
    this.write=this.write.then(()=>this.queue.add(snapshot,index,event.data,key)).catch(()=>{
     record.interrupted=true;
     void this.stop('INTERRUPTED','Η ασφαλής τοπική αποθήκευση απέτυχε. Η λήψη τερματίστηκε.');
    });
   });
   recorder.addEventListener('error',()=>{
    if(this.recorder!==recorder)return;
    if(this.conversationAudio&&this.continuation?.record.standby)this.handleAudioFailure();
    else void this.stop('INTERRUPTED');
   });
   recorder.start(1000);
   record.recording=true;
   this.recorder=recorder;
   this.activeRecord=record;
   return recorder;
  }
  async finishRecorder(recorder,record,interrupted){
   if(recorder&&recorder.state!=='inactive'){
    await Promise.race([new Promise(ok=>{recorder.addEventListener('stop',ok,{once:true});try{recorder.stop();}catch{ok();}}),sleep(3000)]);
   }
   await this.write;
   if(record){
    record.recording=false;
    record.interrupted=record.interrupted||interrupted;
    await this.queue.put(record).catch(()=>{});
   }
  }
  handleAudioFailure(){
   if(this.audioFailed||this.stopping||!this.current)return;
   this.audioFailed=true;
   this.updateAudioGap('NETWORK',false);
   this.networkGap=false;
   this.updateAudioGap('MIXER',true);
   this.stopVoiceAudio();
   this.audioWarning='Η συνομιλία δεν καταγράφεται. Η ζωντανή εικόνα και η τοπική εγγραφή συνεχίζονται.';
   this.status(this.connected?'Ζωντανή μετάδοση · εγγραφή στη συσκευή':'Εγγραφή στη συσκευή · εκτός μετάδοσης');
   void this.sendState('RECORDING').catch(()=>{});
   const previous=this.recorder,previousRecord=this.activeRecord;
   const fallback=this.continuation;
   if(fallback?.record.standby&&previous){
    try{
     this.startRecorder(fallback.record,new MediaStream(this.stream.getVideoTracks()),fallback.key);
     fallback.record.standby=false;
     this.jobs.set(fallback.record.id,fallback.record);
     const snapshot={...fallback.record};
     this.write=this.write.then(()=>this.queue.put(snapshot)).catch(()=>{});
     this.previousRecorder=this.finishRecorder(previous,previousRecord,false).finally(()=>this.closeConversationAudio());
    }catch{
     // Keep the original camera and room active if the replacement encoder also fails.
     this.status('Η ζωντανή εικόνα συνεχίζεται · αστοχία τοπικής εγγραφής.');
    }
   }
   this.audioIndicator();
  }
  async recover(){const remote=(await this.api('/guard/shift-report-video/captures')).captures;const local=await this.queue.list();for(const item of local){if(new Date(item.upload_deadline)<=new Date()){await this.queue.remove(item.id);continue;}if(item.owner!==this.owner)continue;if(item.standby){await this.queue.remove(item.id);continue;}const c=remote.find(r=>r.id===item.id);if(!c)continue;if(c.storage_state==='READY'){item.ready=true;await this.queue.clearChunks(item.id);}if(item.recording&&!item.ready){item.recording=false;item.interrupted=true;this.sequence=Math.max(this.sequence,c.state_sequence||0);this.jobs.set(item.id,item);if(!item.parentCaptureId){this.current=c;await this.sendState('INTERRUPTED').catch(()=>{});}}if(!c.report_id&&Number(c.session_id)===this.identity.sessionId&&!item.parentCaptureId&&!this.current)this.current=c;item.report_id=c.report_id;await this.queue.put(item);this.jobs.set(item.id,item);}await this.renderQueue();}
  async getKey(c){const r=await this.api('/guard/shift-report-video/captures/'+c.id+'/local-key',{method:'POST'});const i=r.identity;if(i.captureId!==c.id||i.guardId!==this.identity.guardId||i.siteId!==this.identity.siteId||i.sessionId!==Number(c.session_id)||!Number.isSafeInteger(i.companyId)||i.companyId<=0||(this.companyId&&i.companyId!==this.companyId))throw Error('VIDEO_LOCAL_IDENTITY_MISMATCH');this.companyId=i.companyId;const key=await importKey(r.key);r.key='';return{key,identity:i};}
  unpreparedMessage(){return 'Δεν υπάρχει έγκυρη προετοιμασία βίντεο για αυτή τη βάρδια. Συνδεθείτε στο δίκτυο πριν από την offline εγγραφή. Η αναφορά και οι φωτογραφίες παραμένουν διαθέσιμες.';}
  prepared(){const p=this.preparation;return Boolean(p&&this.valid()&&p.owner===this.owner&&p.token===this.token&&p.identity.companyId===this.companyId&&p.identity.guardId===this.identity.guardId&&p.identity.siteId===this.identity.siteId&&p.identity.sessionId===this.identity.sessionId&&Date.now()<p.until&&monotonic()<p.deadline);}
  async prepareOffline(){
   if(this.prepared())return this.preparation;
   if(this.preparing)return this.preparing;
   if(this.preparation)this.preparationClientId=crypto.randomUUID();this.preparation=null;
   if(!this.valid()||!this.config?.enabled||navigator.onLine===false||this.current)return null;
   this.preparing=(async()=>{
    const begin=monotonic(),c=(await this.api('/guard/shift-report-video/captures',{method:'POST',body:{client_capture_id:this.preparationClientId,mode:'RECORD',prepare_only:true}})).capture;
    if(c.mode!=='RECORD'||c.recording_state!=='PREPARED'||Number(c.session_id)!==this.identity.sessionId)throw Error('VIDEO_PREPARATION_UNAVAILABLE');
    const until=Date.parse(c.prepared_until),server=Date.parse(c.server_time),ttl=until-server;
    if(!Number.isFinite(ttl)||ttl<=0||ttl>86400000||!Number.isFinite(until)||Date.now()>=until)throw Error('VIDEO_PREPARATION_EXPIRED');
    const local=await this.getKey(c);if(!this.valid())throw Error('VIDEO_SESSION_CHANGED');
    if(local.identity.sessionId!==this.identity.sessionId||(await this.queue.list()).some(r=>r.id===c.id))throw Error('VIDEO_PREPARATION_USED');
    this.preparation={capture:c,key:local.key,identity:local.identity,owner:this.owner,token:this.token,until,deadline:begin+ttl};
    if(!this.prepared()){this.preparation=null;throw Error('VIDEO_PREPARATION_EXPIRED');}
    if(!this.current&&!this.starting)this.status('Έτοιμο για λήψη και offline εγγραφή · η κάμερα ξεκινά μόνο με επιλογή σας.');return this.preparation;
   })().catch(error=>{this.preparation=null;if(['VIDEO_PREPARATION_EXPIRED','VIDEO_PREPARATION_USED','VIDEO_PREPARATION_UNAVAILABLE'].includes(error.message))this.preparationClientId=crypto.randomUUID();if(this.valid()&&!this.current&&!this.starting)this.status(this.unpreparedMessage());return null;}).finally(()=>{this.preparing=null;this.controls();});
   return this.preparing;
  }
  async start(mode){if(!this.valid()){this.preparation=null;this.status(this.unpreparedMessage());return;}if(this.current||this.starting||!this.config?.enabled)return;this.audioFailed=false;this.networkGap=false;this.previousRecorder=null;this.continuation=null;this.audioRequested=this.config.audio_enabled===true&&this.node('microphone')?.checked===true;this.starting=true;const generation=++this.generation;try{
    if(!root.MediaRecorder||!navigator.mediaDevices?.getUserMedia||!mimeType(root.MediaRecorder))throw Error('VIDEO_RECORDER_UNSUPPORTED');this.node('live').disabled=this.node('record').disabled=true;
    let c,localKey,prepared=null;
    if(mode==='RECORD'){
     prepared=await this.prepareOffline();if(!prepared||!this.prepared())throw Error('VIDEO_PREPARATION_UNAVAILABLE');
     c=prepared.capture;localKey=prepared;this.preparation=null;this.preparationClientId=crypto.randomUUID();
    }else{
     if(navigator.onLine===false)throw Error('VIDEO_PREPARATION_UNAVAILABLE');
     const mixer=this.config.voice_enabled===true&&this.config.capabilities?.resilient_conversation===true?await this.prepareConversationAudio():null;
     this.conversationAudio=mixer;
     if(!this.valid()||generation!==this.generation){this.closeConversationAudio();return;}
     if(mixer&&!this.prepared())await this.prepareOffline();
     c=(await this.api('/guard/shift-report-video/captures',{method:'POST',body:{client_capture_id:crypto.randomUUID(),mode,audio_requested:this.audioRequested,capabilities:{resilient_conversation:mixer!==null&&this.prepared()&&this.preparation.until>Date.now()+this.config.max_duration_seconds*1000}}})).capture;
     if(!c.voice_allowed)this.closeConversationAudio();
    }
    if(!this.valid()||generation!==this.generation){this.closeConversationAudio();void this.api('/guard/shift-report-video/captures/'+c.id+'/state',{method:'POST',body:{sequence:(c.state_sequence||0)+1,recording_state:'STOPPED',connection_state:'DISCONNECTED'}}).catch(()=>{});return;}
    this.current=c;this.audioWarning=mode==='LIVE'&&this.config.voice_enabled&&!c.voice_allowed?'Η συνομιλία δεν είναι διαθέσιμη για αυτή τη λήψη.':'';this.sequence=c.state_sequence||0;localKey=localKey||await this.getKey(c);if(!this.valid()||generation!==this.generation)return;this.key=localKey.key;
    const record=this.newRecord({...c,mode},localKey);
    this.write=Promise.resolve();this.mediaStartedAt=NaN;
    if(c.voice_allowed){
     await this.reserveContinuation(c.id);
     if(!this.continuation)this.closeConversationAudio();
    }
    try{await this.queue.reserve(record);}catch{this.current=null;this.key=null;throw Error('VIDEO_PREPARATION_USED_OR_STORAGE_UNAVAILABLE');}if(!this.valid()||generation!==this.generation){await this.queue.remove(c.id).catch(()=>{});this.key=null;return;}this.jobs.set(c.id,record);
    this.stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:720},frameRate:{ideal:24,max:30}}});if(!this.valid()||generation!==this.generation){this.stopTracks();throw Error('VIDEO_SESSION_CHANGED');}if(mode==='RECORD'&&(Date.now()>=prepared.until||monotonic()>=prepared.deadline)){this.stopTracks();throw Error('VIDEO_PREPARATION_EXPIRED');}if(this.stream.getAudioTracks().length){this.stopTracks();throw Error('VIDEO_AUDIO_FORBIDDEN');}if(this.audioRequested){try{if(!c.audio_allowed)throw Error('VIDEO_AUDIO_NOT_ALLOWED');const mic=await navigator.mediaDevices.getUserMedia({video:false,audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true}});if(!this.valid()||generation!==this.generation){for(const t of mic.getTracks())t.stop();throw Error('VIDEO_SESSION_CHANGED');}for(const t of mic.getAudioTracks()){this.stream.addTrack(t);t.addEventListener('ended',()=>this.audioIndicator());}}catch(error){if(!this.valid()||generation!==this.generation)throw error;this.audioRequested=false;this.audioWarning='Δεν δόθηκε ή δεν είναι διαθέσιμη άδεια για το μικρόφωνό σας.';}}this.audioIndicator();const preview=this.node('preview');preview.srcObject=this.stream;preview.hidden=false;await preview.play().catch(()=>{});for(const track of this.stream.getVideoTracks())track.addEventListener('ended',()=>{if(this.recorder?.state==='recording')void this.stop('INTERRUPTED');});
    this.stream.getVideoTracks()[0].addEventListener('mute',()=>{if(this.recorder?.state==='recording')void this.stop('INTERRUPTED');});
    let recordingStream=this.stream;
    this.mediaStartedAt=monotonic();
    if(c.voice_allowed){
     const mixer=this.conversationAudio;
     try{
      if(mixer?.context.state!=='running')throw Error('VIDEO_MIXER_UNAVAILABLE');
      const microphone=this.stream.getAudioTracks()[0];
      if(microphone)mixer.detachMicrophone=this.addRecordingAudio(microphone);
      const mixedTrack=mixer.destination.stream.getAudioTracks()[0];
      recordingStream=new MediaStream([...this.stream.getVideoTracks(),mixedTrack]);
      const onFailure=()=>{if(mixer===this.conversationAudio&&this.recorder?.state==='recording')this.handleAudioFailure();};
      mixedTrack.addEventListener('ended',onFailure);
      mixer.context.onstatechange=()=>{if(mixer.context.state!=='running')onFailure();};
     }catch{
      this.closeConversationAudio();
      this.audioFailed=true;
      this.updateAudioGap('MIXER',true);
      record.audio_interruptions[0].start_ms=0;
      this.discardStandby();
      this.audioWarning='Η συνομιλία δεν είναι διαθέσιμη. Η εικόνα συνεχίζεται.';
     }
    }
    record.audio_requested=this.audioRequested;
    try{this.startRecorder(record,recordingStream,this.key);}catch(error){
     if(!this.conversationAudio)throw error;
     this.closeConversationAudio();this.discardStandby();this.audioFailed=true;
     this.updateAudioGap('MIXER',true);record.audio_interruptions[0].start_ms=0;
     this.audioWarning='Η συνομιλία δεν είναι διαθέσιμη. Η εικόνα συνεχίζεται.';
     this.startRecorder(record,this.stream,this.key);
    }
    const remaining=mode==='RECORD'?Math.max(0,Math.min(c.max_duration_seconds*1000,prepared.deadline-monotonic(),prepared.until-Date.now())):Math.max(0,new Date(c.record_deadline)-Date.now());this.durationTimer=setTimeout(()=>{void this.stop('STOPPED');},remaining);await this.queue.put(record);await this.sendState('RECORDING').catch(()=>{});if(!this.valid()||generation!==this.generation||this.recorder?.state!=='recording')return;this.status(navigator.onLine===false?'Εγγραφή στη συσκευή · εκτός μετάδοσης':mode==='LIVE'?'Εγγραφή στη συσκευή · σύνδεση μετάδοσης…':'Εγγραφή στη συσκευή · χωρίς ζωντανή μετάδοση');this.controls();this.heartbeat=setInterval(()=>{if(!this.valid()){this.transition();return;}if(this.recorder?.state!=='recording')return;void this.sendState('RECORDING').catch(()=>{});},5000);if(mode==='LIVE')void this.connect();
   }catch(e){this.discardStandby();this.stopTracks();if(generation!==this.generation)return;if(this.current){await this.sendState('INTERRUPTED').catch(()=>{});const abandoned=this.current.id;if(!this.recorder){await this.queue.remove(abandoned).catch(()=>{});this.jobs.delete(abandoned);this.current=null;this.key=null;}}if(e.message==='VIDEO_AUDIO_NOT_ALLOWED'&&this.node('microphone'))this.node('microphone').checked=false;this.status(e.message==='VIDEO_AUDIO_NOT_ALLOWED'?'Το μικρόφωνο δεν είναι διαθέσιμο. Επιλέξτε ξανά λήψη για συνέχεια μόνο με εικόνα.':e.name==='NotAllowedError'?'Δεν δόθηκε άδεια κάμερας. Η αναφορά παραμένει διαθέσιμη.':e.message.startsWith('VIDEO_PREPARATION_')?this.unpreparedMessage():e.message==='VIDEO_RECORDER_UNSUPPORTED'?'Αυτός ο browser δεν υποστηρίζει ασφαλή εγγραφή βίντεο.':`Η λήψη δεν ξεκίνησε (${e.message}).`);this.controls();}finally{this.starting=false;this.controls();}}
  async loadLiveKit(){if(this.livekit)return this.livekit;if(root.LivekitClient)return(this.livekit=root.LivekitClient);if(!this.livePromise)this.livePromise=new Promise((ok,no)=>{const script=document.createElement('script');script.src=new URL('../vendor/livekit-client-2.26.3.umd.js',new URL('shift-video/client.js',location.href)).href;script.onload=()=>ok(root.LivekitClient);script.onerror=()=>no(Error('VIDEO_LIVE_CLIENT_UNAVAILABLE'));document.head.append(script);});return(this.livekit=await this.livePromise);}
  retryLiveConnection(){
   if(this.liveRetry||this.recorder?.state!=='recording'||this.stopping||globalThis.navigator?.onLine===false)return;
   this.liveRetry=setTimeout(()=>{this.liveRetry=null;if(!this.connected)void this.connect();},2000);
  }
  async connect(){if(!this.valid()||!this.current||this.recorder?.state!=='recording'||this.connecting||globalThis.navigator?.onLine===false)return;this.connecting=true;const capture=this.current;try{const sdk=await this.loadLiveKit(),access=await this.api('/guard/shift-report-video/captures/'+capture.id+'/live-access',{method:'POST'});if(!this.valid()||this.current!==capture||this.recorder?.state!=='recording')return;if(globalThis.navigator?.onLine===false)return;const priorRoom=this.room;this.room=null;this.stopVoiceAudio();await priorRoom?.disconnect();
    const room=this.room=new sdk.Room({adaptiveStream:true,dynacast:true});
    const roomActive=()=>this.room===room&&this.current===capture;
    const receive=(track,participant)=>{if(roomActive())this.receiveVoice(track,participant);};
    room.on(sdk.RoomEvent.TrackSubscribed,(track,_publication,participant)=>receive(track,participant));
    room.on(sdk.RoomEvent.TrackUnsubscribed,track=>{if(roomActive()&&track.kind==='audio')this.stopVoiceAudio(track);});
    room.on(sdk.RoomEvent.TrackMuted,publication=>{if(roomActive()&&publication.kind==='audio'&&publication.trackSid===this.remoteVoiceTrack?.sid)this.stopVoiceAudio();});
    room.on(sdk.RoomEvent.TrackUnmuted,(publication,participant)=>{if(publication.track)receive(publication.track,participant);});
    const disconnected=()=>{
     if(!roomActive())return;
     this.connectionLost();
     if(this.recorder?.state==='recording')this.status('Εγγραφή στη συσκευή · εκτός μετάδοσης');
    };
    room.on(sdk.RoomEvent.Disconnected,()=>{disconnected();if(roomActive())this.retryLiveConnection();});
    room.on(sdk.RoomEvent.Reconnecting,disconnected);
    room.on(sdk.RoomEvent.Reconnected,()=>{
     if(!roomActive()||!this.valid()||this.recorder?.state!=='recording')return;
     this.connectionRestored();
     void this.sendState('RECORDING').catch(()=>{});
    });
    await room.connect(access.url,access.token,{autoSubscribe:capture.voice_allowed===true&&!this.audioFailed});if(!this.valid()||this.room!==room||globalThis.navigator?.onLine===false||this.current!==capture||this.recorder?.state!=='recording'){await room.disconnect();return;}const track=new sdk.LocalVideoTrack(this.stream.getVideoTracks()[0].clone());try{await room.localParticipant.publishTrack(track,{source:sdk.Track.Source.Camera,videoCodec:'vp8',videoEncoding:{maxBitrate:1000000,maxFramerate:24}});}catch(error){track.stop();throw error;}for(const original of this.stream.getAudioTracks()){if(original.readyState==='live'){const microphone=new sdk.LocalAudioTrack(Object.assign(original.clone(),{enabled:true}));try{await room.localParticipant.publishTrack(microphone,{source:sdk.Track.Source.Microphone});}catch{microphone.stop();this.audioWarning='Ο ήχος μετάδοσης δεν είναι διαθέσιμος. Η ζωντανή εικόνα συνεχίζεται.';}}}this.connectionRestored();await this.sendState('RECORDING').catch(()=>{});}catch{this.connected=false;try{await this.room?.disconnect();}catch{}this.room=null;this.stopVoiceAudio();if(this.recorder?.state==='recording')this.status('Εγγραφή στη συσκευή · εκτός μετάδοσης');this.retryLiveConnection();}finally{this.connecting=false;}}
  async sendState(state){if(!this.current||!this.valid()||navigator.onLine===false)return;const id=this.current.id;const out=await this.api('/guard/shift-report-video/captures/'+id+'/state',{method:'POST',body:{sequence:++this.sequence,recording_state:state,audio_requested:this.audioRequested===true,connection_state:this.connected?'CONNECTED':'DISCONNECTED',voice_recording_ready:this.recordingVoiceReady(),audio_interruptions:this.jobs.get(id)?.audio_interruptions}});this.voiceStatus(out.capture);if(out.capture.recording_state==='STOPPED'&&this.recorder?.state==='recording')void this.stop('STOPPED');return out;}
  stopTracks(){clearTimeout(this.liveRetry);this.liveRetry=null;this.stopVoiceAudio();this.closeConversationAudio();for(const t of this.stream?.getTracks()||[])t.stop();this.stream=null;this.audioIndicator();this.connected=false;void this.room?.disconnect();this.room=null;if(this.node('preview')){this.node('preview').srcObject=null;this.node('preview').hidden=true;}}
  async stop(state='STOPPED',message=null){
   if(this.stopping)return this.stopping;
   if(!this.current)return;
   this.generation++;
   this.stopping=(async()=>{
    clearInterval(this.heartbeat);clearTimeout(this.durationTimer);
    this.updateAudioGap('NETWORK',false);
    this.updateAudioGap('MIXER',false);
    await this.finishRecorder(this.recorder,this.activeRecord||this.jobs.get(this.current.id),state==='INTERRUPTED');
    await this.previousRecorder;
    this.discardStandby();
    this.stopTracks();this.recorder=null;this.activeRecord=null;this.key=null;
    await this.sendState(state).catch(()=>{});
    this.status(message||(state==='INTERRUPTED'?'Η εγγραφή διακόπηκε από τη συσκευή · βίντεο σε αναμονή.':'Η εγγραφή τερματίστηκε · βίντεο σε αναμονή.'));
    this.controls();await this.renderQueue();void this.resume();
   })().finally(()=>{this.stopping=null;});
   return this.stopping;
  }
  reportCaptureIds(){
   if(!this.current)return [];
   return [this.current.id,...[...this.jobs.values()].filter(r=>r.parentCaptureId===this.current.id).map(r=>r.id)];
  }
  async prepareSubmission(){if(this.starting&&this.recorder?.state!=='recording'){this.generation++;const c=this.current;if(c){this.current=null;this.key=null;this.jobs.delete(c.id);void this.queue.remove(c.id).catch(()=>{});void this.api('/guard/shift-report-video/captures/'+c.id+'/state',{method:'POST',body:{sequence:++this.sequence,recording_state:'STOPPED',connection_state:'DISCONNECTED'}}).catch(()=>{});}this.discardStandby();this.stopTracks();this.status('Η εκκρεμής εκκίνηση κάμερας ακυρώθηκε. Η αναφορά υποβάλλεται κανονικά.');return null;}if(this.recorder&&this.recorder.state!=='inactive')await Promise.race([this.stop('STOPPED'),sleep(4000)]).catch(()=>{});if(!this.valid())return null;const ids=this.reportCaptureIds();return ids.length>1?ids:this.current?.id;}
  async submitted(report){if(!this.current)return;for(const id of this.reportCaptureIds()){const record=this.jobs.get(id);if(record){record.report_id=report.id;await this.queue.put(record);}}this.current=null;this.sequence=0;this.audioRequested=false;this.audioWarning='';if(this.node('microphone'))this.node('microphone').checked=false;this.controls();this.status('Η αναφορά υποβλήθηκε. Το βίντεο ανεβαίνει ανεξάρτητα.');await this.renderQueue();void this.resume();void this.prepareOffline();}
  async resume(){if(!this.valid()||this.uploading||this.recorder?.state==='recording'||!navigator.onLine||!this.config?.enabled)return;this.uploading=true;try{for(const r of this.jobs.values()){if(!this.valid())break;if(r.ready||r.recording||r.terminal||r.bytes===0)continue;try{const remote=(await this.api('/guard/shift-report-video/captures')).captures.find(c=>c.id===r.id);if(!remote)continue;if(remote.storage_state==='READY'){r.ready=true;await this.queue.clearChunks(r.id);await this.queue.put(r);continue;}this.sequence=Math.max(this.sequence,remote.state_sequence||0);if((['PREPARED','STARTING','RECORDING','INTERRUPTED'].includes(remote.recording_state)||(r.audio_interruptions?.length&&remote.storage_state==='PENDING'))&&Number(remote.session_id)===this.identity.sessionId){const response=await this.api('/guard/shift-report-video/captures/'+r.id+'/state',{method:'POST',body:{sequence:++this.sequence,recording_state:'STOPPED',audio_requested:r.audio_requested===true,connection_state:'DISCONNECTED',audio_interruptions:r.audio_interruptions}});if(response.capture.recording_state!=='STOPPED')continue;}const {key}=await this.getKey(remote),parts=[];const rows=(await this.queue.chunks(r.id)).sort((a,b)=>a.index-b.index);for(let n=0;n<rows.length;n++){const c=rows[n];if(c.index!==n)throw Error('VIDEO_LOCAL_CHUNK_MISSING');parts.push(await crypto.subtle.decrypt({name:'AES-GCM',iv:c.iv,additionalData:aad(r,n)},key,c.cipher));}const blob=new Blob(parts,{type:r.mime});if(blob.size!==r.bytes)throw Error('VIDEO_LOCAL_SIZE_MISMATCH');r.sha256=hex(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer()));await this.queue.put(r);let c=(await this.api('/guard/shift-report-video/captures/'+r.id+'/upload',{method:'POST',body:{file_size:blob.size,mime_type:r.mime,sha256:r.sha256}})).capture;while(c.storage_state==='UPLOADING'&&c.uploaded_offset<blob.size){const bytes=await blob.slice(c.uploaded_offset,c.uploaded_offset+CHUNK).arrayBuffer();c=(await this.api('/guard/shift-report-video/captures/'+r.id+'/upload',{method:'PATCH',headers:{'Content-Type':'application/offset+octet-stream','Upload-Offset':String(c.uploaded_offset)},body:bytes})).capture;r.progress=Math.round(c.uploaded_offset/blob.size*100);await this.renderQueue();}if(c.storage_state!=='READY')c=(await this.api('/guard/shift-report-video/captures/'+r.id+'/complete',{method:'POST'})).capture;r.ready=c.storage_state==='READY';r.error=null;await this.queue.put(r);if(r.ready)await this.queue.clearChunks(r.id);}catch(e){r.error=e.message;r.terminal=e.status===422||e.status===410;await this.queue.put(r).catch(()=>{});}}}finally{this.uploading=false;await this.renderQueue();}}
  async renderQueue(){const list=this.node('queue');list.replaceChildren();for(const r of this.jobs.values()){if(r.owner!==this.owner)continue;const item=document.createElement('p');item.className='shift-video-queue-item';item.textContent=(r.report_id?'Αναφορά #'+r.report_id+' · ':'Τρέχουσα αναφορά · ')+(r.ready?'Το βίντεο αποθηκεύτηκε':r.terminal?'Το βίντεο δεν είναι διαθέσιμο για ανέβασμα':r.recording?'Εγγραφή στη συσκευή':'Βίντεο σε αναμονή'+(r.progress?' · '+r.progress+'%':''))+(r.error&&!r.terminal?' · επανάληψη όταν αποκατασταθεί η σύνδεση':'');list.append(item);}}
  invalidate(text){this.invalid=true;this.generation++;this.preparation=null;for(const r of this.requests)r.abort();clearInterval(this.heartbeat);clearInterval(this.retryTimer);clearTimeout(this.durationTimer);try{if(this.recorder?.state==='recording')this.recorder.stop();}catch{}this.discardStandby();this.stopTracks();this.key=null;this.jobs.clear();this.current=null;this.node('queue').replaceChildren();this.status(text);this.controls();}
  destroy(){this.invalidate('Η κάμερα τερματίστηκε.');this.destroyed=true;root.removeEventListener('offline',this.offline);root.removeEventListener('online',this.online);root.removeEventListener('storage',this.transition);root.removeEventListener('pagehide',this.pagehide);document.removeEventListener('visibilitychange',this.visibility);}
 }
 const api={VideoQueue,CaptureController,identityOf,ownerKey,mimeType,importKey,aad,companyOf};if(typeof module==='object'&&module.exports)module.exports=api;else root.AegisShiftVideo=api;
})(typeof window==='undefined'?globalThis:window);
