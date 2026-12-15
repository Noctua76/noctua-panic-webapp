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
   this.offline=()=>{this.connected=false;this.room?.disconnect();if(this.recorder?.state==='recording')this.status('Εγγραφή στη συσκευή · εκτός μετάδοσης');else if(!this.current)this.status(this.prepared()?'Έτοιμο για offline εγγραφή στη συγκεκριμένη βάρδια.':this.unpreparedMessage());this.controls();};this.online=()=>{if(this.recorder?.state==='recording'){if(this.current?.mode==='LIVE')void this.connect();else void this.sendState('RECORDING').catch(()=>{});}else{void this.resume();if(!this.current)void this.prepareOffline();}this.controls();};this.transition=()=>{if(!this.valid())this.invalidate('Η συνεδρία άλλαξε. Η κάμερα τερματίστηκε.');};this.visibility=()=>{if(document.visibilityState==='visible'&&this.recorder&&this.recorder.state!=='inactive'&&this.stream?.getVideoTracks().some(t=>t.readyState==='ended'||t.muted))void this.stop('INTERRUPTED');};this.pagehide=()=>{void this.stop('INTERRUPTED');this.stopTracks();};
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
     ||this.recorder?.state!=='recording'||this.conversationAudio?.context.state!=='running'
     ||this.remoteVoiceTrack===track)return;
   this.stopVoiceAudio();
   try{this.detachRecordedVoice=this.addRecordingAudio(track.mediaStreamTrack);}
   catch{void this.stop('INTERRUPTED','Η εγγραφή συνομιλίας διακόπηκε. Το βίντεο παραμένει σε αναμονή.');return;}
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
   node.textContent=recording&&voice
    ?(this.remoteVoiceTrack?'Καταγράφεται η φωνή του διαχειριστή':'Η φωνή του διαχειριστή καταγράφεται όταν μιλά')+(microphone?' · καταγράφεται και το μικρόφωνό σας':' · το μικρόφωνό σας είναι κλειστό')
    :microphone&&recording?'Μικρόφωνο ενεργό · καταγράφεται ήχος'
    :recording?'Μικρόφωνο κλειστό · καταγράφεται μόνο εικόνα'
    :'Μικρόφωνο κλειστό · ενεργοποιείται μόνο με δική σας επιλογή.';
  }
  async recover(){const remote=(await this.api('/guard/shift-report-video/captures')).captures;const local=await this.queue.list();for(const item of local){if(new Date(item.upload_deadline)<=new Date()){await this.queue.remove(item.id);continue;}if(item.owner!==this.owner)continue;const c=remote.find(r=>r.id===item.id);if(!c)continue;if(c.storage_state==='READY'){item.ready=true;await this.queue.clearChunks(item.id);}if(item.recording&&!item.ready){item.recording=false;item.interrupted=true;this.sequence=Math.max(this.sequence,c.state_sequence||0);this.current=c;await this.sendState('INTERRUPTED').catch(()=>{});}if(!c.report_id&&Number(c.session_id)===this.identity.sessionId&&!this.current)this.current=c;item.report_id=c.report_id;await this.queue.put(item);this.jobs.set(item.id,item);}await this.renderQueue();}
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
  async start(mode){if(!this.valid()){this.preparation=null;this.status(this.unpreparedMessage());return;}if(this.current||this.starting||!this.config?.enabled)return;this.audioRequested=this.config.audio_enabled===true&&this.node('microphone')?.checked===true;this.starting=true;const generation=++this.generation;try{
    if(!root.MediaRecorder||!navigator.mediaDevices?.getUserMedia||!mimeType(root.MediaRecorder))throw Error('VIDEO_RECORDER_UNSUPPORTED');this.node('live').disabled=this.node('record').disabled=true;
    let c,localKey,prepared=null;
    if(mode==='RECORD'){
     prepared=await this.prepareOffline();if(!prepared||!this.prepared())throw Error('VIDEO_PREPARATION_UNAVAILABLE');
     c=prepared.capture;localKey=prepared;this.preparation=null;this.preparationClientId=crypto.randomUUID();
    }else{
     if(navigator.onLine===false)throw Error('VIDEO_PREPARATION_UNAVAILABLE');
     const mixer=this.config.voice_enabled===true&&this.config.capabilities?.records_conversation===true?await this.prepareConversationAudio():null;
     this.conversationAudio=mixer;
     if(!this.valid()||generation!==this.generation){this.closeConversationAudio();return;}
     c=(await this.api('/guard/shift-report-video/captures',{method:'POST',body:{client_capture_id:crypto.randomUUID(),mode,audio_requested:this.audioRequested,capabilities:{records_conversation:mixer!==null}}})).capture;
     if(!c.voice_allowed)this.closeConversationAudio();
    }
    if(!this.valid()||generation!==this.generation){this.closeConversationAudio();void this.api('/guard/shift-report-video/captures/'+c.id+'/state',{method:'POST',body:{sequence:(c.state_sequence||0)+1,recording_state:'STOPPED',connection_state:'DISCONNECTED'}}).catch(()=>{});return;}
    this.current=c;this.audioWarning=mode==='LIVE'&&this.config.voice_enabled&&!c.voice_allowed?'Η συνομιλία δεν είναι διαθέσιμη για αυτή τη λήψη.':'';this.sequence=c.state_sequence||0;localKey=localKey||await this.getKey(c);if(!this.valid()||generation!==this.generation)return;this.key=localKey.key;
    const record={id:c.id,owner:this.owner,identity:localKey.identity,session_id:c.session_id,mode,audio_requested:this.audioRequested,report_id:null,upload_deadline:c.upload_deadline,mime:null,bytes:0,chunks:0,recording:false,ready:false};
    try{await this.queue.reserve(record);}catch{this.current=null;this.key=null;throw Error('VIDEO_PREPARATION_USED_OR_STORAGE_UNAVAILABLE');}if(!this.valid()||generation!==this.generation){await this.queue.remove(c.id).catch(()=>{});this.key=null;return;}this.jobs.set(c.id,record);
    this.stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:720},frameRate:{ideal:24,max:30}}});if(!this.valid()||generation!==this.generation){this.stopTracks();throw Error('VIDEO_SESSION_CHANGED');}if(mode==='RECORD'&&(Date.now()>=prepared.until||monotonic()>=prepared.deadline)){this.stopTracks();throw Error('VIDEO_PREPARATION_EXPIRED');}if(this.stream.getAudioTracks().length){this.stopTracks();throw Error('VIDEO_AUDIO_FORBIDDEN');}if(this.audioRequested){try{if(!c.audio_allowed)throw Error('VIDEO_AUDIO_NOT_ALLOWED');const mic=await navigator.mediaDevices.getUserMedia({video:false,audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true}});if(!this.valid()||generation!==this.generation){for(const t of mic.getTracks())t.stop();throw Error('VIDEO_SESSION_CHANGED');}for(const t of mic.getAudioTracks()){this.stream.addTrack(t);t.addEventListener('ended',()=>this.audioIndicator());}}catch(error){if(!this.valid()||generation!==this.generation)throw error;this.audioRequested=false;this.audioWarning='Δεν δόθηκε ή δεν είναι διαθέσιμη άδεια για το μικρόφωνό σας.';}}this.audioIndicator();const preview=this.node('preview');preview.srcObject=this.stream;preview.hidden=false;await preview.play().catch(()=>{});for(const track of this.stream.getVideoTracks())track.addEventListener('ended',()=>{if(this.recorder?.state==='recording')void this.stop('INTERRUPTED');});
    const captureKey=this.key;this.stream.getVideoTracks()[0].addEventListener('mute',()=>{if(this.recorder?.state==='recording')void this.stop('INTERRUPTED');});let recordingStream=this.stream;
    if(this.conversationAudio){
     const mixer=this.conversationAudio;
     if(mixer.context.state!=='running')throw Error('VIDEO_CONVERSATION_RECORDER_UNAVAILABLE');
     const microphone=this.stream.getAudioTracks()[0];
     if(microphone)mixer.detachMicrophone=this.addRecordingAudio(microphone);
     recordingStream=new MediaStream([...this.stream.getVideoTracks(),...mixer.destination.stream.getAudioTracks()]);
     mixer.context.onstatechange=()=>{
      if(mixer===this.conversationAudio&&mixer.context.state!=='running'&&this.recorder?.state==='recording')
       void this.stop('INTERRUPTED','Η εγγραφή συνομιλίας διακόπηκε. Το βίντεο παραμένει σε αναμονή.');
     };
    }
    const recorder=this.recorder=new MediaRecorder(recordingStream,{mimeType:mimeType(MediaRecorder,recordingStream.getAudioTracks().length>0),videoBitsPerSecond:1000000,audioBitsPerSecond:64000});record.mime=recorder.mimeType.split(';')[0];record.recording=true;this.bytes=0;this.write=Promise.resolve();recorder.addEventListener('dataavailable',event=>{if(!event.data.size)return;const index=record.chunks++;record.bytes+=event.data.size;const snapshot={...record};if(record.bytes>c.max_bytes){record.chunks--;record.bytes-=event.data.size;record.interrupted=true;void this.stop('INTERRUPTED');this.status('Η λήψη τερματίστηκε στο όριο μεγέθους.');return;}this.write=this.write.then(()=>this.queue.add(snapshot,index,event.data,captureKey)).catch(()=>{record.interrupted=true;void this.stop('INTERRUPTED');this.status('Η ασφαλής τοπική αποθήκευση απέτυχε. Η λήψη τερματίστηκε.');});});recorder.addEventListener('error',()=>{void this.stop('INTERRUPTED');});recorder.start(1000);const remaining=mode==='RECORD'?Math.max(0,Math.min(c.max_duration_seconds*1000,prepared.deadline-monotonic(),prepared.until-Date.now())):Math.max(0,new Date(c.record_deadline)-Date.now());this.durationTimer=setTimeout(()=>{void this.stop('STOPPED');},remaining);await this.queue.put(record);await this.sendState('RECORDING').catch(()=>{});if(!this.valid()||generation!==this.generation||recorder.state!=='recording')return;this.status(navigator.onLine===false?'Εγγραφή στη συσκευή · εκτός μετάδοσης':mode==='LIVE'?'Εγγραφή στη συσκευή · σύνδεση μετάδοσης…':'Εγγραφή στη συσκευή · χωρίς ζωντανή μετάδοση');this.controls();this.heartbeat=setInterval(()=>{if(!this.valid()){this.transition();return;}if(this.recorder?.state!=='recording')return;void this.sendState('RECORDING').catch(()=>{});},5000);if(mode==='LIVE')void this.connect();
   }catch(e){this.stopTracks();if(generation!==this.generation)return;if(this.current){await this.sendState('INTERRUPTED').catch(()=>{});const abandoned=this.current.id;if(!this.recorder){await this.queue.remove(abandoned).catch(()=>{});this.jobs.delete(abandoned);this.current=null;this.key=null;}}if(e.message==='VIDEO_AUDIO_NOT_ALLOWED'&&this.node('microphone'))this.node('microphone').checked=false;this.status(e.message==='VIDEO_AUDIO_NOT_ALLOWED'?'Το μικρόφωνο δεν είναι διαθέσιμο. Επιλέξτε ξανά λήψη για συνέχεια μόνο με εικόνα.':e.name==='NotAllowedError'?'Δεν δόθηκε άδεια κάμερας. Η αναφορά παραμένει διαθέσιμη.':e.message.startsWith('VIDEO_PREPARATION_')?this.unpreparedMessage():e.message==='VIDEO_RECORDER_UNSUPPORTED'?'Αυτός ο browser δεν υποστηρίζει ασφαλή εγγραφή βίντεο.':`Η λήψη δεν ξεκίνησε (${e.message}).`);this.controls();}finally{this.starting=false;this.controls();}}
  async loadLiveKit(){if(this.livekit)return this.livekit;if(root.LivekitClient)return(this.livekit=root.LivekitClient);if(!this.livePromise)this.livePromise=new Promise((ok,no)=>{const script=document.createElement('script');script.src=new URL('../vendor/livekit-client-2.26.3.umd.js',new URL('shift-video/client.js',location.href)).href;script.onload=()=>ok(root.LivekitClient);script.onerror=()=>no(Error('VIDEO_LIVE_CLIENT_UNAVAILABLE'));document.head.append(script);});return(this.livekit=await this.livePromise);}
  async connect(){if(!this.valid()||!this.current||this.recorder?.state!=='recording'||this.connecting)return;this.connecting=true;const capture=this.current;try{const sdk=await this.loadLiveKit(),access=await this.api('/guard/shift-report-video/captures/'+capture.id+'/live-access',{method:'POST'});if(!this.valid()||this.current!==capture||this.recorder?.state!=='recording')return;const priorRoom=this.room;this.room=null;this.stopVoiceAudio();await priorRoom?.disconnect();
    const room=this.room=new sdk.Room({adaptiveStream:true,dynacast:true});
    const roomActive=()=>this.room===room&&this.current===capture;
    const receive=(track,participant)=>{if(roomActive())this.receiveVoice(track,participant);};
    room.on(sdk.RoomEvent.TrackSubscribed,(track,_publication,participant)=>receive(track,participant));
    room.on(sdk.RoomEvent.TrackUnsubscribed,track=>{if(roomActive()&&track.kind==='audio')this.stopVoiceAudio(track);});
    room.on(sdk.RoomEvent.TrackMuted,publication=>{if(roomActive()&&publication.kind==='audio'&&publication.trackSid===this.remoteVoiceTrack?.sid)this.stopVoiceAudio();});
    room.on(sdk.RoomEvent.TrackUnmuted,(publication,participant)=>{if(publication.track)receive(publication.track,participant);});
    const disconnected=()=>{
     if(!roomActive())return;
     this.stopVoiceAudio();this.connected=false;
     if(this.recorder?.state==='recording')this.status('Εγγραφή στη συσκευή · εκτός μετάδοσης');
    };
    room.on(sdk.RoomEvent.Disconnected,disconnected);
    room.on(sdk.RoomEvent.Reconnecting,disconnected);
    room.on(sdk.RoomEvent.Reconnected,()=>{
     if(!roomActive()||!this.valid()||this.recorder?.state!=='recording')return;
     for(const participant of room.remoteParticipants.values())
      for(const publication of participant.audioTrackPublications.values())
       if(publication.track&&!publication.isMuted)receive(publication.track,participant);
     this.connected=true;this.status('Ζωντανή μετάδοση · εγγραφή στη συσκευή');
    });
    await room.connect(access.url,access.token,{autoSubscribe:capture.voice_allowed===true});if(!this.valid()||this.current!==capture||this.recorder?.state!=='recording'){await room.disconnect();return;}const track=new sdk.LocalVideoTrack(this.stream.getVideoTracks()[0].clone());try{await room.localParticipant.publishTrack(track,{source:sdk.Track.Source.Camera,videoCodec:'vp8',videoEncoding:{maxBitrate:1000000,maxFramerate:24}});}catch(error){track.stop();throw error;}for(const original of this.stream.getAudioTracks()){if(original.readyState==='live'){const microphone=new sdk.LocalAudioTrack(Object.assign(original.clone(),{enabled:true}));try{await room.localParticipant.publishTrack(microphone,{source:sdk.Track.Source.Microphone});}catch{microphone.stop();this.audioWarning='Ο ήχος μετάδοσης δεν είναι διαθέσιμος. Η ζωντανή εικόνα συνεχίζεται.';}}}this.connected=true;this.status('Ζωντανή μετάδοση · εγγραφή στη συσκευή');await this.sendState('RECORDING').catch(()=>{});}catch{this.connected=false;try{await this.room?.disconnect();}catch{}this.room=null;this.stopVoiceAudio();if(this.recorder?.state==='recording')this.status('Εγγραφή στη συσκευή · εκτός μετάδοσης');}finally{this.connecting=false;}}
  async sendState(state){if(!this.current||!this.valid()||navigator.onLine===false)return;const id=this.current.id;const out=await this.api('/guard/shift-report-video/captures/'+id+'/state',{method:'POST',body:{sequence:++this.sequence,recording_state:state,audio_requested:this.audioRequested===true,connection_state:this.connected?'CONNECTED':'DISCONNECTED'}});this.voiceStatus(out.capture);if(out.capture.recording_state==='STOPPED'&&this.recorder?.state==='recording')void this.stop('STOPPED');return out;}
  stopTracks(){this.stopVoiceAudio();this.closeConversationAudio();for(const t of this.stream?.getTracks()||[])t.stop();this.stream=null;this.audioIndicator();this.connected=false;void this.room?.disconnect();this.room=null;if(this.node('preview')){this.node('preview').srcObject=null;this.node('preview').hidden=true;}}
  async stop(state='STOPPED',message=null){if(this.stopping)return this.stopping;if(!this.current)return;this.generation++;this.stopping=(async()=>{clearInterval(this.heartbeat);clearTimeout(this.durationTimer);const record=this.jobs.get(this.current.id);if(this.recorder&&this.recorder.state!=='inactive'){await Promise.race([new Promise(ok=>{this.recorder.addEventListener('stop',ok,{once:true});try{this.recorder.stop();}catch{ok();}}),sleep(3000)]);}await this.write;this.stopTracks();this.recorder=null;if(record){record.recording=false;record.interrupted=record.interrupted||state==='INTERRUPTED';await this.queue.put(record).catch(()=>{});}this.key=null;await this.sendState(state).catch(()=>{});this.status(message||(state==='INTERRUPTED'?'Η εγγραφή διακόπηκε από τη συσκευή · βίντεο σε αναμονή.':'Η εγγραφή τερματίστηκε · βίντεο σε αναμονή.'));this.controls();await this.renderQueue();void this.resume();})().finally(()=>{this.stopping=null;});return this.stopping;}
  async prepareSubmission(){if(this.starting&&this.recorder?.state!=='recording'){this.generation++;const c=this.current;if(c){this.current=null;this.key=null;this.jobs.delete(c.id);void this.queue.remove(c.id).catch(()=>{});void this.api('/guard/shift-report-video/captures/'+c.id+'/state',{method:'POST',body:{sequence:++this.sequence,recording_state:'STOPPED',connection_state:'DISCONNECTED'}}).catch(()=>{});}this.stopTracks();this.status('Η εκκρεμής εκκίνηση κάμερας ακυρώθηκε. Η αναφορά υποβάλλεται κανονικά.');return null;}if(this.recorder&&this.recorder.state!=='inactive')await Promise.race([this.stop('STOPPED'),sleep(4000)]).catch(()=>{});return this.valid()?this.current?.id:null;}
  async submitted(report){if(!this.current)return;const record=this.jobs.get(this.current.id);if(record){record.report_id=report.id;await this.queue.put(record);}this.current=null;this.sequence=0;this.audioRequested=false;this.audioWarning='';if(this.node('microphone'))this.node('microphone').checked=false;this.controls();this.status('Η αναφορά υποβλήθηκε. Το βίντεο ανεβαίνει ανεξάρτητα.');await this.renderQueue();void this.resume();void this.prepareOffline();}
  async resume(){if(!this.valid()||this.uploading||this.recorder?.state==='recording'||!navigator.onLine||!this.config?.enabled)return;this.uploading=true;try{for(const r of this.jobs.values()){if(!this.valid())break;if(r.ready||r.recording||r.terminal||r.bytes===0)continue;try{const remote=(await this.api('/guard/shift-report-video/captures')).captures.find(c=>c.id===r.id);if(!remote)continue;if(remote.storage_state==='READY'){r.ready=true;await this.queue.clearChunks(r.id);await this.queue.put(r);continue;}this.sequence=Math.max(this.sequence,remote.state_sequence||0);if(['PREPARED','STARTING','RECORDING','INTERRUPTED'].includes(remote.recording_state)&&Number(remote.session_id)===this.identity.sessionId){const response=await this.api('/guard/shift-report-video/captures/'+r.id+'/state',{method:'POST',body:{sequence:++this.sequence,recording_state:'STOPPED',audio_requested:r.audio_requested===true,connection_state:'DISCONNECTED'}});if(response.capture.recording_state!=='STOPPED')continue;}const {key}=await this.getKey(remote),parts=[];const rows=(await this.queue.chunks(r.id)).sort((a,b)=>a.index-b.index);for(let n=0;n<rows.length;n++){const c=rows[n];if(c.index!==n)throw Error('VIDEO_LOCAL_CHUNK_MISSING');parts.push(await crypto.subtle.decrypt({name:'AES-GCM',iv:c.iv,additionalData:aad(r,n)},key,c.cipher));}const blob=new Blob(parts,{type:r.mime});if(blob.size!==r.bytes)throw Error('VIDEO_LOCAL_SIZE_MISMATCH');r.sha256=hex(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer()));await this.queue.put(r);let c=(await this.api('/guard/shift-report-video/captures/'+r.id+'/upload',{method:'POST',body:{file_size:blob.size,mime_type:r.mime,sha256:r.sha256}})).capture;while(c.storage_state==='UPLOADING'&&c.uploaded_offset<blob.size){const bytes=await blob.slice(c.uploaded_offset,c.uploaded_offset+CHUNK).arrayBuffer();c=(await this.api('/guard/shift-report-video/captures/'+r.id+'/upload',{method:'PATCH',headers:{'Content-Type':'application/offset+octet-stream','Upload-Offset':String(c.uploaded_offset)},body:bytes})).capture;r.progress=Math.round(c.uploaded_offset/blob.size*100);await this.renderQueue();}if(c.storage_state!=='READY')c=(await this.api('/guard/shift-report-video/captures/'+r.id+'/complete',{method:'POST'})).capture;r.ready=c.storage_state==='READY';r.error=null;await this.queue.put(r);if(r.ready)await this.queue.clearChunks(r.id);}catch(e){r.error=e.message;r.terminal=e.status===422||e.status===410;await this.queue.put(r).catch(()=>{});}}}finally{this.uploading=false;await this.renderQueue();}}
  async renderQueue(){const list=this.node('queue');list.replaceChildren();for(const r of this.jobs.values()){if(r.owner!==this.owner)continue;const item=document.createElement('p');item.className='shift-video-queue-item';item.textContent=(r.report_id?'Αναφορά #'+r.report_id+' · ':'Τρέχουσα αναφορά · ')+(r.ready?'Το βίντεο αποθηκεύτηκε':r.terminal?'Το βίντεο δεν είναι διαθέσιμο για ανέβασμα':r.recording?'Εγγραφή στη συσκευή':'Βίντεο σε αναμονή'+(r.progress?' · '+r.progress+'%':''))+(r.error&&!r.terminal?' · επανάληψη όταν αποκατασταθεί η σύνδεση':'');list.append(item);}}
  invalidate(text){this.invalid=true;this.generation++;this.preparation=null;for(const r of this.requests)r.abort();clearInterval(this.heartbeat);clearInterval(this.retryTimer);clearTimeout(this.durationTimer);try{if(this.recorder?.state==='recording')this.recorder.stop();}catch{}this.stopTracks();this.key=null;this.jobs.clear();this.current=null;this.node('queue').replaceChildren();this.status(text);this.controls();}
  destroy(){this.invalidate('Η κάμερα τερματίστηκε.');this.destroyed=true;root.removeEventListener('offline',this.offline);root.removeEventListener('online',this.online);root.removeEventListener('storage',this.transition);root.removeEventListener('pagehide',this.pagehide);document.removeEventListener('visibilitychange',this.visibility);}
 }
 const api={VideoQueue,CaptureController,identityOf,ownerKey,mimeType,importKey,aad,companyOf};if(typeof module==='object'&&module.exports)module.exports=api;else root.AegisShiftVideo=api;
})(typeof window==='undefined'?globalThis:window);
