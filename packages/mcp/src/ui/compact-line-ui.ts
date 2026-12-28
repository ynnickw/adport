import { phosphor } from './phosphor.js';

/** One-line results for outcomes that need no card: applied changes, empty reads and errors. */
export const COMPACT_LINE_STYLES = String.raw`
    .content:has(> .line) { padding:0 }
    .line-row { display:flex; align-items:center; gap:8px; width:auto; min-height:40px; padding:8px 14px; color:var(--muted); font-size:12px; line-height:1.45; list-style:none }
    .line-row::-webkit-details-marker { display:none }
    .line-row .logo { width:20px; height:20px; padding:2px; border:0; border-radius:5px }
    .line-text { flex:1; min-width:0; overflow-wrap:anywhere }
    .line-text b { margin-inline-end:6px; color:var(--ink); font-weight:650 }
    .line-row > .ph { font-size:14px }
    .line-done { color:var(--green) }
    .line-failed .line-text b { color:var(--red) }
    details.line { padding:0; border:0 }
    .line-row > .line-caret { font-size:12px; transform:rotate(-90deg); transition:transform .15s }
    details.line[open] .line-caret { transform:none }
    .line-details { padding:2px 14px 12px }
    .line-actions { padding:0 14px 12px }
`;

export const COMPACT_LINE_UI = String.raw`
    // Anything a person must notice (warnings, policy adjustments, partial or
    // unconfirmed writes) keeps its full card. Callers check that first.
    function renderLine({title,text,provider,tone,details}) {
      const lead=(tone==='done'?'<span class="line-done">${phosphor('check-bold')}</span>':'')+(provider?logo(provider):'');
      const copy=(syntheticResult?'Synthetic demo · ':'')+(text||'');
      const row=lead+'<span class="line-text" role="'+(tone==='failed'?'alert':'status')+'"><b>'+esc(title)+'</b>'+esc(copy)+'</span>';
      const kind='line'+(tone==='failed'?' line-failed':'');
      app.innerHTML='<section class="content">'+(details
        ?'<details class="'+kind+'"><summary class="line-row">'+row+'${phosphor('caret-down', 'ph line-caret')}</summary><div class="line-details">'+details+'</div></details>'
        :'<div class="'+kind+'"><div class="line-row">'+row+'</div></div>')+'</section>';
    }
`;
