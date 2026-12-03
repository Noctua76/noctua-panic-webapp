(function(root){
 'use strict';
 root.createSecureQuestionnaireUI=function({baseUrl,getHeaders,onComplete}){
  let container=document.getElementById('secure-incident-assistant');
  if(!container){container=document.createElement('section');container.id='secure-incident-assistant';container.className='card hidden secure-questionnaire';container.setAttribute('aria-label','Incident Questionnaires');document.getElementById('incident-assistant')?.after(container);}
  container.classList.add('secure-questionnaire');
  const engine=new root.AegisQuestionnaireEngine.Controller({baseUrl,getHeaders,onComplete,onChange:render});
  const messages={INITIALIZING:'Φόρτωση ερωτηματολογίου…',EDITING:'Έτοιμο για καταγραφή',RAM_ONLY:'Μόνο στη μνήμη — μην κλείσεις τη σελίδα.',LOCALLY_SEALED:'Κρυπτογραφημένο draft στη συσκευή',SERVER_CHECKPOINTED:'Επιβεβαιωμένη ασφαλής φύλαξη draft στον server',SUBMITTING:'Αναμονή επιβεβαίωσης υποβολής…',RETRY_REQUIRED:'Η υποβολή δεν επιβεβαιώθηκε. Οι απαντήσεις διατηρούνται για επανάληψη.',RECOVERY_REQUIRED:'Απαιτείται σύνδεση και επανάληψη ανάκτησης.',DRAFT_CONFLICT:'Διαφορετική έκδοση draft — διατηρείται για ελεγχόμενη ανάκτηση.',RETENTION_ONLY:'Το incident έχει κλείσει. Το draft διατηρείται ως μη υποβληθέν στοιχείο.'};
  const errorMessages={REQUIRED_ANSWER_MISSING:'Συμπλήρωσε όλες τις υποχρεωτικές απαντήσεις.',INVALID_ANSWER:'Έλεγξε το μήκος και τη μορφή των απαντήσεων.',SECURE_STORAGE_WRITE_FAILED:'Η ασφαλής αποθήκευση δεν ολοκληρώθηκε. Μην κλείσεις τη σελίδα.',SECURE_STORAGE_UNAVAILABLE:'Η ασφαλής αποθήκευση δεν είναι διαθέσιμη. Μην κλείσεις τη σελίδα.',SUBMISSION_RECEIPT_INVALID:'Δεν επιβεβαιώθηκε η υποβολή. Οι απαντήσεις διατηρούνται για επανάληψη.'};
  function render(view){
   if(view.state==='CLEARED'){container.replaceChildren();container.classList.add('hidden');return;}
   const message=view.message||(view.state==='SUBMITTED'?'Οι απαντήσεις υποβλήθηκαν και επιβεβαιώθηκαν.':'');
   const flows=(view.flows||[]).filter(f=>f.visible);container.classList.toggle('hidden',!flows.length&&!message);
   for(const node of [...container.children])if(node.dataset.flow&&!flows.some(f=>f.key===node.dataset.flow))node.remove();
   let notice=container.querySelector('[data-notice]');
   if(message){if(!notice){notice=document.createElement('p');notice.dataset.notice='yes';notice.className='secure-questionnaire-notice';notice.setAttribute('role','status');container.prepend(notice);}notice.textContent=message;}else notice?.remove();
   for(const flow of flows){
    let card=[...container.children].find(n=>n.dataset.flow===flow.key);
    if(!card){
     card=document.createElement('div');card.dataset.flow=flow.key;card.className='secure-questionnaire-flow';
     const header=document.createElement('div');header.className='secure-questionnaire-header';
     const title=document.createElement('h3');title.textContent='Καταγραφή συμβάντος';
     const incident=document.createElement('span');incident.className='secure-questionnaire-incident';incident.textContent=`Incident #${flow.incidentId}`;header.append(title,incident);card.append(header);
     const status=document.createElement('p');status.dataset.status='yes';status.className='secure-questionnaire-status';status.setAttribute('role','status');status.setAttribute('aria-live','polite');card.append(status);
     const offline=document.createElement('p');offline.className='secure-questionnaire-custody';offline.textContent='Κρυπτογραφημένο draft. Η ανάκτηση μετά από επανεκκίνηση απαιτεί online επαλήθευση της αρχικής συνεδρίας.';card.append(offline);
     const fields=document.createElement('fieldset');fields.dataset.fields='yes';fields.className='secure-questionnaire-fields';const legend=document.createElement('legend');legend.className='secure-questionnaire-sr-only';legend.textContent=`Ερωτήσεις για το Incident #${flow.incidentId}`;fields.append(legend);card.append(fields);
     const error=document.createElement('p');error.dataset.error='yes';error.className='secure-questionnaire-error';error.setAttribute('role','alert');error.hidden=true;card.append(error);
     const actions=document.createElement('div');actions.className='secure-questionnaire-actions';
     const submit=document.createElement('button');submit.type='button';submit.dataset.submit='yes';submit.className='secure-questionnaire-submit';submit.textContent='Υποβολή απαντήσεων';submit.addEventListener('click',()=>void engine.submit(flow).catch(()=>{}));actions.append(submit);
     const retry=document.createElement('button');retry.type='button';retry.dataset.retry='yes';retry.className='secure-questionnaire-retry';retry.textContent='Επανάληψη φόρτωσης';retry.addEventListener('click',()=>void engine.initialize(flow).catch(()=>{}));actions.append(retry);card.append(actions);container.append(card);
    }
    card.dataset.state=flow.state;
    card.querySelector('[data-status]').textContent=messages[flow.state]||'Η κατάσταση του draft δεν είναι διαθέσιμη.';
    const fields=card.querySelector('[data-fields]');fields.disabled=Boolean(flow.transitioning)||Boolean(flow.submitting)||Boolean(flow.finalPayload)||!flow.snapshot||flow.state==='DRAFT_CONFLICT';
    if(flow.snapshot&&!fields.querySelector('[data-question]')){
     for(const [index,q] of flow.snapshot.questions.entries()){
      const block=document.createElement('div');block.className='secure-questionnaire-question';
      const inputId=`secure-answer-${flow.incidentId}-${index}`,helpId=inputId+'-help',countId=inputId+'-count',errorId=inputId+'-error';
      const label=document.createElement('label');label.htmlFor=inputId;label.className='secure-questionnaire-label';
      const text=document.createElement('span');text.textContent=`${q.position}. ${q.prompt}`;
      const requirement=document.createElement('span');requirement.className='secure-questionnaire-requirement';requirement.dataset.required=String(Boolean(q.required));requirement.textContent=q.required?'Υποχρεωτικό':'Προαιρετικό';label.append(text,requirement);
      const area=document.createElement(q.type==='SHORT_TEXT'?'input':'textarea');area.id=inputId;area.className='secure-questionnaire-answer';if(q.type==='SHORT_TEXT')area.type='text';else area.rows=4;
      area.dataset.question=q.id;area.value=flow.answers[q.id]||'';area.maxLength=q.maxLength*2;area.required=Boolean(q.required);area.autocomplete='off';area.placeholder=q.type==='SHORT_TEXT'?'Σύντομη απάντηση…':'Γράψε την απάντησή σου εδώ…';
      area.setAttribute('aria-describedby',[q.help?helpId:null,countId,errorId].filter(Boolean).join(' '));
      const help=document.createElement('small');help.id=helpId;help.className='secure-questionnaire-help';help.textContent=q.help||'';help.hidden=!q.help;
      const count=document.createElement('small');count.id=countId;count.dataset.count=q.id;count.className='secure-questionnaire-count';count.textContent=`${[...area.value].length} / ${q.maxLength}`;
      const fieldError=document.createElement('small');fieldError.id=errorId;fieldError.className='secure-questionnaire-field-error';fieldError.hidden=true;
      area.addEventListener('input',()=>{if([...area.value].length>q.maxLength)area.value=[...area.value].slice(0,q.maxLength).join('');count.textContent=`${[...area.value].length} / ${q.maxLength}`;void engine.update(flow,q.id,area.value).catch(()=>{});});
      block.append(label,area,help,count,fieldError);fields.append(block);
     }
    }
    const showError=Boolean(flow.error)&&['RETRY_REQUIRED','RECOVERY_REQUIRED','DRAFT_CONFLICT','RAM_ONLY'].includes(flow.state);
    const error=card.querySelector('[data-error]');error.hidden=!showError;error.textContent=showError?(errorMessages[flow.error]||'Η ενέργεια δεν επιβεβαιώθηκε. Διατήρησε τη σελίδα ανοικτή και έλεγξε τη σύνδεσή σου.'):'';
    for(const area of fields.querySelectorAll('[data-question]')){
     if(document.activeElement!==area)area.value=flow.answers[area.dataset.question]||'';
     const q=flow.snapshot.questions.find(q=>q.id===area.dataset.question),block=area.closest('.secure-questionnaire-question');
     block.querySelector('[data-count]').textContent=`${[...area.value].length} / ${q.maxLength}`;
     const invalid=showError&&flow.error==='REQUIRED_ANSWER_MISSING'&&q.required&&!area.value.trim();area.setAttribute('aria-invalid',String(Boolean(invalid)));
     const fieldError=block.querySelector('.secure-questionnaire-field-error');fieldError.hidden=!invalid;fieldError.textContent=invalid?'Η απάντηση είναι υποχρεωτική.':'';
    }
    const submit=card.querySelector('[data-submit]');submit.disabled=Boolean(flow.submitting)||!flow.snapshot||['DRAFT_CONFLICT','RETENTION_ONLY'].includes(flow.state);submit.textContent=flow.submitting?'Υποβολή…':flow.finalPayload?'Επανάληψη υποβολής':'Υποβολή απαντήσεων';
    card.querySelector('[data-retry]').hidden=Boolean(flow.snapshot); // No external content or HTML interpolation.
   }
  }
  return engine;
 };
})(globalThis);
