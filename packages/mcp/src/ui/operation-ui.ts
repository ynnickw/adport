import { phosphor } from './phosphor.js';
import { OPERATION_RECONCILIATION_UI } from './operation-reconciliation-ui.js';

/** Runs inside the shared, offline iframe closure. */
export const OPERATION_UI_SCRIPT = String.raw`
    // Adport Cloud ends every request within this time.
    const operationLimitMs=300000;
    const callOperationTool=(tool,args)=>callTool(tool,args,operationLimitMs);
    const attempts = new Map(), pendingRequests = new Map();
    let cancelHold = () => {}, expiryTimer, approvalWatch = 0;
    const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
    ${OPERATION_RECONCILIATION_UI}
    const human = value => String(value).replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[_.]/g,' ').replace(/^./,c=>c.toUpperCase());
    function dataFields(value, prefix='', depth=0) {
      if (!object(value) || depth>8) return [];
      return Object.entries(value).filter(([key])=>!['_adport','data_source','pending_operation_id'].includes(key)).flatMap(([key,item])=>{
        const path=prefix?prefix+'.'+key:key;
        return object(item)?dataFields(item,path,depth+1):[{path,label:human(path),after:item}];
      });
    }
    function valueHTML(value,compact=false) {
      if (value===null || value===undefined) return '<span class="unavailable">Not set</span>';
      if (Array.isArray(value)) return value.length?'<ul class="review-list">'+value.slice(0,compact?3:undefined).map(item=>'<li>'+(object(item)?fieldsHTML(dataFields(item),compact):valueHTML(item,compact))+'</li>').join('')+'</ul>'+(compact && value.length>3?'<span class="operation-note">'+(value.length-3)+' more in Details</span>':''):'<span class="unavailable">None</span>';
      if (object(value)) return fieldsHTML(dataFields(value),compact);
      const text=typeof value==='boolean'?(value?'Yes':'No'):String(value);
      return esc(compact && text.length>400?text.slice(0,400)+'… (full value in Details)':text);
    }
    function fieldValueHTML(field,compact=false) {
      const currency=currencyOf(field), isMoney=field.format==='money';
      const format=value=>isMoney && available(value)?esc(money(value/1e6,currency,6)):valueHTML(value,compact);
      const hasBefore=Object.hasOwn(field,'before') && field.before!==undefined;
      const changed=hasBefore && JSON.stringify(field.before)!==JSON.stringify(field.after);
      if (changed && Array.isArray(field.before) && Array.isArray(field.after)) {
        const key=value=>JSON.stringify(value), before=new Set(field.before.map(key)),after=new Set(field.after.map(key));
        return field.after.filter(v=>!before.has(key(v))).map(v=>'<span class="review-added">+ '+valueHTML(v)+'</span>').concat(field.before.filter(v=>!after.has(key(v))).map(v=>'<span class="review-removed">− '+valueHTML(v)+'</span>')).join(' ') || valueHTML(field.after);
      }
      return (changed?'<span class="review-before">'+format(field.before)+'</span><span class="review-arrow" role="img" aria-label="to">${phosphor('arrow-right')}</span>':'')+'<span class="review-after">'+format(field.after)+'</span>';
    }
    function fieldsHTML(fields,compact=false) {
      return '<dl class="review-fields">'+fields.map(field=>{
        const isMoney=field.format==='money';
        return '<div class="review-field"><dt>'+esc(field.label)+(isMoney?' · '+esc(currencyOf(field) || 'account units'):'')+'</dt><dd'+(field.format==='text'?' class="review-copy"':isMoney?' class="review-money"':'')+'>'+fieldValueHTML(field,compact)+'</dd></div>';
      }).join('')+'</dl>';
    }
    /** Every change one approval covers, never a sample: the list scrolls instead. */
    const outcomeLabels={applied:'Applied',failed:'Not confirmed',refused:'Not applied',not_attempted:'Skipped'};
    function changeListHTML(items,result) {
      const outcomes=new Map(arr(result?.details?.changes).filter(object).map(item=>[item.change,item]));
      const several=key=>new Set(items.map(item=>item[key])).size>1, platforms=several('provider'), accounts=platforms || several('accountId');
      return '<ol class="change-list" tabindex="0" aria-label="'+items.length+' changes">'+items.map((item,index)=>{
        const outcome=outcomes.get(index+1);
        return '<li><div class="change-target">'+(platforms?logo(item.provider):'')+'<span><b>'+esc(item.subject)+'</b>'+(accounts?'<small>Account '+esc(item.accountId)+'</small>':'')+'</span></div>'
          +'<div class="change-values">'+item.fields.map(field=>'<span><small>'+esc(field.label)+'</small> '+fieldValueHTML(field,true)+'</span>').join('')
          +(outcome?'<span class="change-outcome" data-outcome="'+esc(outcome.status)+'">'+esc(outcomeLabels[outcome.status] || 'Not confirmed')+'</span>':'')+'</div>'
          +[...arr(item.notices),...(outcome?.message?[outcome.message]:[])].map(note=>'<p>'+esc(note)+'</p>').join('')+'</li>';
      }).join('')+'</ol>';
    }
    function legacyFields(preview) {
      const fields=arr(preview.budgetDeltas).map(v=>({label:v.target || 'Budget',format:'money',currency:v.currency,...(available(v.fromMicros)?{before:v.fromMicros}:{}),after:v.toMicros}));
      const explicit=arr(preview.fieldChanges);
      if(explicit.length && explicit.every(field=>object(field) && typeof field.field==='string' && typeof field.before==='string' && typeof field.after==='string')) return [...fields,...explicit.map(field=>({label:field.field,before:field.before,after:field.after}))];
      for (const change of arr(preview.changes)) {
        const text=String(change);
        if (/^!/.test(text)) continue;
        if (fields.length && /budget|amount_micros/i.test(text)) continue;
        const match=text.match(/^~\s+.*?\b(status|configured_status|bidding_strategy|delivery|bid|name|DailyBudget|value)\s*:?\s*(.*?)\s*→\s*(.+)$/i);
        if (match) { fields.push({label:human(match[1]),...(match[2].trim()?{before:match[2].trim()}:{}),after:match[3].trim()});continue; }
        const start=text.indexOf('{'),end=text.lastIndexOf('}');
        if (start>=0 && end>start) { try { fields.push(...dataFields(JSON.parse(text.slice(start,end+1))));continue; } catch {} }
        fields.push({label:/^-/.test(text)?'Remove':/^\+/.test(text)?'Create':'Change',after:text.replace(/^[+~!-]\s*/, '')});
      }
      return fields;
    }
    function operationOf(data,meta) { return meta?.tool==='recommendation_apply' && object(data.result)?data.result:data; }
    const pendingOf=result=>{const data=resultData(result);return operationOf(data,data._adport).pending_operation_id;};
    function approvalLinkUrl(value,pending) {
      if(typeof value!=='string' || typeof pending!=='string') return null;
      try {
        const url=new URL(value);
        const local=url.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
        if(url.username || url.password || url.protocol!=='https:' && !local) return null;
        if(url.pathname==='/approvals/'+encodeURIComponent(pending) || url.pathname==='/dashboard/approvals') return url.href;
      } catch {}
      return null;
    }
    function operationHeader(title,subject,provider) {
      return '<div class="operation-heading">'+(provider?logo(provider):'')+'<div><h2>'+esc(title)+'</h2>'+(subject?'<p>'+esc(subject)+'</p>':'')+'</div></div>';
    }
    function connectionRecovery(data,args,meta) {
      const recovery=data.details?.connection_recovery,project=args.project_id || meta.context?.project_id;
      if(data.error!=='NOT_CONNECTED' || data.details?.apply_state!=='NOT_STARTED' || !object(recovery)
        || !['account_selection','connection_changed','reconnect'].includes(recovery.kind)
        || typeof project!=='string' || recovery.project_id!==project
        || recovery.dashboard_url!=='https://app.adport.dev/dashboard/analytics') return null;
      return {kind:recovery.kind,project_id:project,dashboard_url:recovery.dashboard_url};
    }
    async function refreshConnectionPreview(tool,args,pending) {
      const attempt=attempts.get(pending);
      if(!attempt?.recovery || attempt.refreshing || pendingOf(state.result)!==pending) return;
      const previewArgs={...args};delete previewArgs.pending_operation_id;
      attempt.refreshing=true;render(state.result);
      try {
        const result=await callOperationTool(tool,previewArgs),value=resultData(result),meta=value._adport;
        if(result?.isError || value.error) throw new Error(value.message || 'The connection is not ready. Finish account selection before refreshing again.');
        if(value.applied!==false || value.status!=='pending_validation' || typeof value.pending_operation_id!=='string'
          || value.pending_operation_id===pending || meta?.tool!==tool || meta.context?.project_id!==attempt.recovery.project_id
          || galleryStable(meta.approval?.arguments)!==galleryStable(previewArgs)) throw new Error('The fresh preview could not be matched to this operation. Ask your assistant for a new preview.');
        if(pendingOf(state.result)===pending) acceptResult(result,true);
      } catch(error) {
        attempt.message=error?.message || 'The preview could not be refreshed. No apply was requested.';
      } finally {
        attempt.refreshing=false;
        if(pendingOf(state.result)===pending) render(state.result);
      }
    }
    function operationTicketHeading(title,subject,provider,name,isPreview,outcome='Change result') {
      const label=isPreview?'Change preview':outcome;
      const platform=provider?'<span class="operation-ticket-provider">'+logo(provider)+esc(name)+'</span>':'';
      return '<header class="operation-ticket-head"><span class="operation-ticket-label"><i aria-hidden="true"></i>'+label+'</span>'+platform+'</header>'
        +'<h2 class="operation-ticket-title">'+esc(title)+'</h2>'
        +(subject?'<p class="operation-ticket-subject">'+esc(subject)+'</p>':'');
    }
    function operationExpiry(value,expires) {
      const minutes=Math.max(1,Math.round((expires-Date.now())/60000));
      const label=minutes<120?'in '+minutes+' '+(minutes===1?'minute':'minutes')
        :new Intl.DateTimeFormat(state.host.locale,{month:'short',day:'numeric',hour:'numeric',minute:'numeric',timeZoneName:'short'}).format(expires);
      return '<p class="operation-ticket-expiry">Expires <time datetime="'+esc(value)+'" title="'+esc(value)+'">'+esc(label)+'</time></p>';
    }
    const operationPhases={
      applying:'Applying…',
      expired:'Expired',
      used:'Approval used',
      recorded:'Already approved',
      unavailable:'Approval unavailable',
      stale:'Preview changed',
      blocked:'Blocked',
      not_applied:'Not applied',
      unconfirmed:'Unconfirmed',
    };
    const closedPreviews={
      applied:{title:'Approved',tone:'done'},
      used:{title:'Approval used',note:'Check the result in chat'},
      replaced:{title:'Newer preview available',note:'This approval may still work until it expires.'},
      expired:{title:'Expired'},
      not_applied:{title:'Not applied',tone:'failed'},
    };
    async function readApproval(pending) {
      const result=await readResource('ui://adport/approvals/'+encodeURIComponent(pending));
      const status=JSON.parse(result?.contents?.[0]?.text);
      return {...status,state:status.state==='used' && ['REFUSED','NOT_STARTED'].includes(status.outcome)?'not_applied':status.state};
    }
    const unchangedNote=status=>(status.outcome==='REFUSED'?'The platform refused this change'+(typeof status.reason==='string'?': '+status.reason:'')+'.':'The change was not sent.')+' Nothing was changed.';
    const recordedAttempt=status=>status.state==='not_applied'?{phase:'not_applied',message:unchangedNote(status)+' Ask for a new preview to try again.'}
      :status.state==='applied'?{phase:'recorded',message:'Adport recorded this change as applied.'}:null;
    /**
     * The assistant can use this approval from chat, or show a newer preview,
     * while the card stays on screen. Ask the server, so an old card never
     * offers a change that is already made or no longer meant. A host can stop
     * answering while its chat is idle, so a failed read is asked again later.
     */
    async function watchApproval(pending,source,expires) {
      if(!state.hostCapabilities?.serverResources) return;
      const watch=++approvalWatch;
      const current=()=>watch===approvalWatch && state.result===source && Date.now()<expires && (!attempts.has(pending) || attempts.get(pending).closed==='used');
      for(let wait=3000;current();wait=Math.min(wait*1.5,30000)) {
        if(!document.hidden) try {
          const status=await readApproval(pending),next=status.state;
          if(!current()) return;
          if(Object.hasOwn(closedPreviews,next) && attempts.get(pending)?.closed!==next) {
            attempts.set(pending,{closed:next,...(next==='not_applied'?{note:unchangedNote(status)}:{})});render(source);return;
          }
        } catch {}
        await new Promise(resolve=>setTimeout(resolve,wait));
      }
    }
    function renderOperation(raw,meta) {
      clearTimeout(expiryTimer);
      let data=operationOf(raw,meta), pending=data.pending_operation_id;
      const originalPreview=data.preview || {};
      const attempt=attempts.get(pending);
      if (attempt?.data) data=operationOf(attempt.data,attempt.data._adport || meta);
      const preview={...originalPreview,...data.preview},review=preview.review || {},fields=Array.isArray(review.fields)?review.fields.filter(field=>object(field) && typeof field.label==='string' && Object.hasOwn(field,'after') && field.after!==undefined):legacyFields(preview);
      const provider=providerSvg[review.provider]?review.provider:meta.provider || (providerSvg[String(meta.tool).split('_')[0]]?String(meta.tool).split('_')[0]:null);
      let title=review.title || human(String(meta.tool || 'Review change').replace(/^[a-z]+_/,'').replaceAll('_',' '));
      if (review.kind==='remove' && /permanent/i.test(preview.summary || '') && !/permanent/i.test(title)) title+=' permanently';
      const accountId=review.accountId==='multiple'?null:review.accountId || meta.accountId;
      const items=arr(preview.items).filter(item=>object(item) && Array.isArray(item.fields));
      const target=review.subject || String(preview.summary || '').match(/"([^"]+)"/)?.[1];
      const subject=[accountId?'Account '+accountId:'',target].filter(Boolean).join(' · ');
      const applied=data.applied===true && data.status==='applied';
      const accepted=applied && data.result?.details?.status==='ACCEPTED_FOR_PROCESSING' && data.result?.details?.processed===false;
      const warnings=applied?arr(data.result?.warnings).filter(value=>typeof value==='string'):[];
      const partial=['partial','partially_applied'].includes(data.status);
      const expires=Date.parse(data.expires_at), expired=Number.isFinite(expires) && expires<=Date.now();
      const isPreview=data.status==='pending_validation' && data.applied===false && !attempt && !expired;
      const dashboardRequired=typeof data.dashboard_approval_url==='string';
      const dashboardUrl=approvalLinkUrl(data.dashboard_approval_url,pending);
      const canOpenApproval=dashboardUrl && Number.isFinite(expires) && isPreview;
      const approval=meta.approval, bound=typeof pending==='string' && pending.length>0 && object(approval?.arguments) && typeof meta.tool==='string';
      const concrete=Array.isArray(review.fields) || arr(preview.fieldChanges).length || arr(preview.budgetDeltas).length || arr(preview.changes).some(change=>/^[+~-]\s/.test(String(change)) || /\{.+\}/.test(String(change)));
      const complete=typeof preview.summary==='string' && preview.summary.trim() && fields.length>0 && concrete;
      const canApprove=!dashboardRequired && isPreview && Number.isFinite(expires) && bound && complete && meta.capabilities?.can_write!==false;
      const phase=accepted?'Processing pending':applied?(warnings.length?'Applied with warnings':'Applied'):partial?'Partially applied'
        :attempt?(operationPhases[attempt.phase] || operationPhases.unconfirmed):expired?operationPhases.expired
        :dashboardRequired?'Dashboard approval required':canApprove?'':pending?'Review required':'Result';
      const action=canOpenApproval?'<a class="approve approval-link" data-dashboard-approval href="'+esc(dashboardUrl)+'" target="_blank" rel="noopener noreferrer" aria-label="Review and approve in Adport (opens in browser)">Review &amp; approve</a>'
        :canApprove?'<button class="approve" data-approve="true" aria-label="Hold for 0.9 seconds to apply; release to cancel"><span>Hold to apply</span></button>'
        :phase==='Applying…'?'<button class="approve" disabled><span>Applying…</span></button>':'<span class="operation-status" role="status">'+esc(phase)+'</span>';
      const validation=preview.serverValidated===true?'Provider validated':preview.serverValidated===false?'Local preview; provider validation runs on apply':'Validation not reported';
      const detailRows='<p>'+esc(validation)+'</p>'+(!applied && data.expires_at?'<p>Expires '+esc(data.expires_at)+'</p>':'')+'<p>'+esc(preview.summary || 'No change details returned.')+'</p>'+fieldsHTML(fields)+arr(preview.changes).map(v=>'<p>'+esc(v)+'</p>').join('')+(data.result?'<pre>'+esc(JSON.stringify(data.result,null,2))+'</pre>':'')+(attempt?.reconciliation?'<p>Reconciliation</p><pre>'+esc(JSON.stringify(attempt.reconciliation,null,2))+'</pre>':'')+'<p>'+esc(meta.tool || '')+'</p>';
      const details='<section id="operation-details" class="operation-details" hidden>'+detailRows+'</section>';
      const notes=[...arr(review.notices),...arr(preview.notes),...arr(preview.changes).filter(v=>/^!/.test(String(v))).map(v=>String(v).replace(/^!\s*/,'')),...arr(preview.coercions),...warnings];
      const message=attempt?.message || (accepted?'Accepted for processing. Processing is not confirmed.':expired?'Request a fresh preview before applying.':partial?'Check each result before retrying.':dashboardRequired?'A signed-in project member must apply this change in Adport.':pending && !canApprove && !applied && !attempt?'Review the tool response in chat before applying.':review.kind==='update' && fields.length && fields.every(field=>!Object.hasOwn(field,'before'))?'Previous values unavailable':'');
      const recovery=attempt?.recovery?'<p class="operation-note"><a href="'+esc(attempt.recovery.dashboard_url)+'" target="_blank" rel="noopener noreferrer">Open analytics connections ${phosphor('arrow-up-right')}</a></p><p class="operation-note">After finishing account selection, refresh this preview. Refreshing never applies or publishes.</p><button data-refresh-preview="true" '+(attempt.refreshing?'disabled':'')+'>'+(attempt.refreshing?'Refreshing preview…':'Refresh preview')+'</button>':'';
      const linkFeedback=canOpenApproval?'<p class="operation-note" data-approval-link-message role="status" hidden></p>':'';
      const name=providerName(provider,meta.providerNames);
      const checked=isPreview && preview.serverValidated===true
        ?'<p class="operation-ticket-check">'+esc(items.length && !provider?'Every platform':name)+' validated the request in dry run</p>':'';
      const visibleFields=fields.length?fieldsHTML(fields.slice(0,6),true):'<p class="operation-note">No change details were returned.</p>';
      const changeList=items.length?changeListHTML(items,data.result):'';
      const extraFields=fields.length>6?'<p class="operation-note">'+(fields.length-6)+' more changes in Technical details</p>':'';
      const notices=[...new Set(notes)].map(v=>'<p class="operation-ticket-notice"'+(warnings.includes(v)?' role="alert"':'')+'>'+esc(v)+'</p>').join('');
      const feedback=message?'<p class="operation-note" role="status">'+esc(message)+'</p>':'';
      const expiresLabel=isPreview && Number.isFinite(expires)?operationExpiry(data.expires_at,expires):'';
      // A chat approval mounts a second card below the preview it repeats. Results
      // applied from this card stay in place, as the record of what was reviewed.
      if (applied && !accepted && !notices && !recovery && (items.length || !receiptMarkup(data,false)) && !state.hasLocalResult) {
        const field=fields.length===1?fields[0]:null,plain=value=>value===undefined || object(value) || Array.isArray(value)?null
          :field.format==='money' && available(value)?money(value/1e6,currencyOf(field),6):String(value);
        const before=field && plain(field.before),after=field && plain(field.after);
        const change=items.length?'':after===null?(fields.length>1?fields.length+' changes':''):field.label+' '+(before===null || before===after?'':before+' → ')+after;
        return renderLine({title:'Applied',text:[title,target,change].filter(Boolean).join(' · '),provider,tone:'done',
          details:'<div class="operation-details">'+(accountId?'<p>Account '+esc(accountId)+'</p>':'')+changeList+detailRows+'</div>'});
      }
      if (attempt?.closed) {
        const closed=closedPreviews[attempt.closed];
        renderLine({title:closed.title,text:[title,target,attempt.note || closed.note].filter(Boolean).join(' · '),provider,tone:closed.tone,
          details:'<div class="operation-details">'+(accountId?'<p>Account '+esc(accountId)+'</p>':'')+changeList+detailRows+'</div>'});
        if(attempt.closed==='used') watchApproval(pending,state.result,expires);
        return;
      }
      const body=operationTicketHeading(title,subject,provider,name,isPreview,applied && !accepted?'Change applied':undefined)
        +'<div class="operation-ticket-body">'+visibleFields+extraFields+changeList+checked+notices+(items.length?'':receiptMarkup(data,false))+feedback+linkFeedback+recovery+'</div>'
        +'<footer class="operation-footer">'+expiresLabel+'<div class="operation-ticket-controls">'
        +'<button type="button" class="operation-details-toggle" aria-expanded="false" aria-controls="operation-details">Technical details${phosphor('caret-down')}</button>'
        +'<div class="operation-action">'+action+'</div></div>'+details+'</footer>';
      app.innerHTML=chrome('<article class="operation-ticket">'+body+'</article>','');
      app.querySelector('.operation-details-toggle')?.addEventListener('click',event=>{
        const toggle=event.currentTarget,details=app.querySelector('#operation-details');
        details.hidden=!details.hidden;
        toggle.setAttribute('aria-expanded',String(!details.hidden));
      });
      app.querySelectorAll('[data-refresh-preview]').forEach(button=>button.addEventListener('click',()=>refreshConnectionPreview(meta.tool,approval.arguments,pending)));
      if (canOpenApproval) {
        const link=app.querySelector('[data-dashboard-approval]');
        link?.addEventListener('click',event=>{
          if(Date.now()>=expires) {event.preventDefault();render(state.result);return;}
          openApprovalLink(event,link,dashboardUrl);
        });
      }
      if (canApprove || canOpenApproval) {
        const source=state.result;
        if(canApprove) app.querySelectorAll('[data-approve]').forEach(button=>{cancelHold=bindHold(button,()=>{if(state.result===source) approve(meta.tool,approval.arguments,pending,expires);});});
        const updateExpiry=()=>{if(state.result===source && !attempts.has(pending)) {if(Date.now()>=expires) render(state.result);else expiryTimer=setTimeout(updateExpiry,Math.min(expires-Date.now()+5,2147483647));}};
        expiryTimer=setTimeout(updateExpiry,Math.min(expires-Date.now()+5,2147483647));
        watchApproval(pending,source,expires);
      }
    }
    function openApprovalLink(event,link,url) {
      if(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || link.dataset.hostFailed) return;
      const message=app.querySelector('[data-approval-link-message]');
      const failed=()=>{
        link.dataset.hostFailed='true';
        if(message) {
          message.hidden=false;
          message.textContent='If the link does not open, copy it and open it in your browser.';
        }
      };
      if(state.hostCapabilities?.openLinks) {
        event.preventDefault();
        const requestId=id++;
        const timer=setTimeout(()=>{pendingRequests.delete(requestId);failed();},5000);
        pendingRequests.set(requestId,{timer,reject:failed,resolve:result=>{if(result?.isError) failed();}});
        send({jsonrpc:'2.0',id:requestId,method:'ui/open-link',params:{url}});
      } else if(typeof window.openai?.openExternal==='function') {
        try {
          Promise.resolve(window.openai.openExternal({href:url,redirectUrl:false})).catch(failed);
          event.preventDefault();
        } catch {}
      }
    }
    function bindHold(button,complete) {
      let timer=null,interacted=false;
      const cancel=()=>{clearTimeout(timer);timer=null;button.classList.remove('holding');};
      const begin=event=>{
        if(button.disabled || timer!==null) return;
        if(event.type==='keydown') {if(![' ','Enter'].includes(event.key) || event.repeat) return;event.preventDefault();}
        else {if(event.button!==0) return;button.setPointerCapture?.(event.pointerId);}
        interacted=true;button.classList.add('holding');timer=setTimeout(()=>{cancel();complete();},900);
      };
      button.addEventListener('pointerdown',begin);
      button.addEventListener('keydown',event=>{if(event.key==='Escape') cancel();else begin(event);});
      button.addEventListener('pointermove',event=>{if(timer!==null && button.getBoundingClientRect) {const rect=button.getBoundingClientRect();if(event.clientX<rect.left || event.clientX>rect.right || event.clientY<rect.top || event.clientY>rect.bottom) cancel();}});
      ['pointerup','pointerleave','pointercancel','lostpointercapture','blur'].forEach(name=>button.addEventListener(name,cancel));
      button.addEventListener('keyup',event=>{if([' ','Enter','Escape'].includes(event.key)) cancel();});
      button.addEventListener('contextmenu',event=>event.preventDefault());
      // Assistive-technology activation has no physical press/release sequence.
      button.addEventListener('click',event=>{if(event.detail===0 && !interacted && !button.disabled) complete();});
      return cancel;
    }
    function errorPhase(data) {
      const code=data.code || data.error;
      if (code==='PENDING_EXPIRED') return 'expired';
      if (code==='PENDING_NOT_FOUND') {
        return data.details?.apply_result_recorded===true?'recorded':data.details?.approval_consumed===true?'used':'unavailable';
      }
      if (code==='PENDING_MISMATCH') return 'stale';
      if (['POLICY_VIOLATION','PLAN_LIMIT','NOT_CONNECTED','INVALID_INPUT'].includes(code)) return 'blocked';
      if (['REFUSED','NOT_STARTED'].includes(data.details?.apply_state)) return 'not_applied';
      return 'unconfirmed';
    }
    function callHostTool(tool,args) {
      return callOperationTool(tool,args).catch(error=>{throw new Error((error?.message || 'No confirmation arrived.')+' The write may have succeeded; check its status before retrying.');});
    }
    async function approve(tool,args,pending,expires) {
      if(attempts.has(pending) || pendingOf(state.result)!==pending) return;
      if(Date.now()>=expires) {render(state.result);return;}
      const original=resultData(state.result),originalOperation=operationOf(original,original._adport);
      attempts.set(pending,{phase:'applying'});render(state.result);
      try {
        const result=await callHostTool(tool,{...args,pending_operation_id:pending}),value=resultData(result),outcome=operationOf(value,{tool});
        if(!result || result.isError || value.error) {
          const phase=errorPhase(value),message=value.message || 'Adport could not confirm the change.';
          const recovery=connectionRecovery(value,args,original._adport);
          attempts.set(pending,{phase,message:phase==='unconfirmed' && !/before retrying/i.test(message)?message+' Check its status before retrying.':message,reconciliation:reconciliationOf(value,tool,args),...(recovery?{recovery}:{})});
        }
        else if(outcome.applied===true && outcome.status==='applied') {
          const preview={...originalOperation.preview,...outcome.preview};
          const data=tool==='recommendation_apply'?{...value,result:{...outcome,preview}}:{...value,preview};
          attempts.set(pending,{phase:'applied',data});
        }
        else if(['partial','partially_applied'].includes(outcome.status)) attempts.set(pending,{phase:'partial',data:value});
        else attempts.set(pending,{phase:'unconfirmed',message:'The change was not confirmed as applied. Check its status before retrying.'});
      } catch(error) {attempts.set(pending,{phase:'unconfirmed',message:error?.message || 'The change could not be confirmed. Check its status before retrying.'});}
      const publish=()=>{
        // A late response belongs to its original review, never a newer preview.
        const attempt=attempts.get(pending),outcome=attempt.data?operationOf(attempt.data,{tool}):null;
        if(pendingOf(state.result)===pending) {
          if(attempt.data) acceptResult({structuredContent:{...attempt.data,_adport:{...original._adport,...attempt.data._adport,approval:undefined}}},true);
          else render(state.result);
        }
        const details=outcome?.result?.details,resources=arr(outcome?.result?.resourceIds).filter(value=>typeof value==='string'),warnings=arr(outcome?.result?.warnings).filter(value=>typeof value==='string');
        const reportedCounts=receiptInfo(outcome||{}).counts;
        const reconciliation=attempt.reconciliation || (tool==='x_create_repost_promotions' && outcome?.applied===true && outcome.status==='applied'?reconciliationOf(outcome.result,tool,args,true):null);
        const facts={tool,status:attempt.phase,...(reportedCounts.length?{counts:Object.fromEntries(reportedCounts.map(item=>[item.label.toLowerCase(),item.value]))}:{}),...(arr(details?.changes).length?{counts:details.counts,unfinished_changes:details.changes.filter(item=>item?.status!=='applied').slice(0,100)}:{}),...(typeof args.project_id==='string'?{project_id:args.project_id}:{}),...(typeof args.account_id==='string'?{account_id:args.account_id}:{}),...(outcome?{resource_ids:resources.slice(0,100),...(resources.length>100?{resource_ids_truncated:true,total_resource_ids:resources.length}:{}),...(details?.status==='ACCEPTED_FOR_PROCESSING' && details?.processed===false?{processing_status:'ACCEPTED_FOR_PROCESSING',processed:false}:{}),...(warnings.length?{warnings:warnings.slice(0,20)}:{}),...(typeof details?.next_tool==='string'?{next_tool:details.next_tool}:{}),...(typeof details?.resource_receipt==='string'?{resource_receipt:details.resource_receipt}:{})}:{message:attempt.message}),...(reconciliation?{reconciliation,...(reconciliation.resource_ids?{resource_ids:reconciliation.resource_ids}:{}),...(reconciliation.resource_ids_truncated?{resource_ids_truncated:true,total_resource_ids:reconciliation.total_resource_ids}:{})}:{})};
        if(typeof window.openai?.setWidgetState==='function') Promise.resolve().then(()=>window.openai.setWidgetState({lastOperation:facts})).catch(()=>{});
        else send({jsonrpc:'2.0',id:id++,method:'ui/update-model-context',params:{structuredContent:{adport_operation:facts}}});
      };
      // Some hosts replace a failed result with a general message, or stop waiting
      // for a change that is still running. Adport still knows how the change ended.
      const settle=async()=>{
        try {
          const next=recordedAttempt(await readApproval(pending));
          if(next) attempts.set(pending,next);
          return next!==null;
        } catch {return false;}
      };
      const follow=attempts.get(pending).phase==='unconfirmed' && state.hostCapabilities?.serverResources && !await settle();
      publish();
      if(!follow) return;
      const until=Date.now()+operationLimitMs;
      for(let wait=3000;;wait=Math.min(wait*1.5,30000)) {
        await new Promise(resolve=>setTimeout(resolve,wait));
        if(document.hidden) continue;
        if(await settle()) {publish();return;}
        if(Date.now()>=until) return;
      }
    }
    const failureTitles={INVALID_INPUT:'Invalid request',NOT_CONNECTED:'Not connected',PLAN_LIMIT:'Plan limit reached'};
    function renderFailure(data,meta,isWrite) {
      const phase=errorPhase(data),title=phase==='expired'?'Preview expired'
        :phase==='blocked'?failureTitles[data.code] || failureTitles[data.error] || (meta.view==='report'?'Report unavailable':isWrite?'Action blocked':'Not allowed')
        :phase!=='unconfirmed'?operationPhases[phase]:isWrite?'Outcome unconfirmed':data.error==='UNREADABLE_TOOL_RESULT'?'Result unreadable':'Request failed';
      const details='<pre>'+esc(JSON.stringify(data,null,2))+'</pre>';
      // A write that may have gone through must not shrink to a line.
      if(phase!=='unconfirmed' || !isWrite) {
        return renderLine({title,text:data.message || 'See the tool response for details.',provider:meta.provider,tone:'failed',details});
      }
      app.innerHTML=chrome(operationHeader(title,meta.accountId,meta.provider)+'<p class="operation-note" role="alert">'+esc(data.message || 'Check the result before retrying.')+'</p><p class="operation-note">Check the current state before retrying.</p><details><summary>Details</summary>'+details+'</details>','');
    }
`;
