/** Presentation adapters retain native counts, bounds, dates, and units. */
export const PLANNING_UI = String.raw`
    const forecastNames=new Set(['meta_delivery_estimate','pinterest_audience_estimate','snapchat_audience_size','spotify_audience_estimate','spotify_bid_estimate']);
    const unavailableEstimateCurrency='Account currency unavailable for these estimates.';

    function planningAmount(value,currency,scale=0) {
      const amount=scale===0&&typeof value==='number'&&Number.isFinite(value)?value:nativeReportDecimal(value,scale);
      return amount===null?null:reportAmount(amount,currency,{showCurrency:true});
    }

    function planningBidRange(lowMicros,highMicros,currency) {
      return planningRange(planningAmount(lowMicros,currency,6),planningAmount(highMicros,currency,6));
    }

    function planningCountRange(low,high) {
      const count=value=>reportNumber(value)===null?null:new Intl.NumberFormat(state.host.locale||'en').format(value);
      return planningRange(count(low),count(high));
    }

    function planningRange(low,high) {
      if(low===high)return low;
      if(low===null)return 'High '+high;
      if(high===null)return 'Low '+low;
      return low+'–'+high;
    }

    function planningCurrencyNotes(currency,rows,key) {
      return !currency&&rows.some(row=>row[key]!==null)?[unavailableEstimateCurrency]:[];
    }

    function monthlyHistory(months) {
      const names=['JANUARY','FEBRUARY','MARCH','APRIL','MAY','JUNE','JULY','AUGUST','SEPTEMBER','OCTOBER','NOVEMBER','DECEMBER'];
      const points=new Map();
      for(const row of workflowRows(months)) {
        const month=names.indexOf(String(row.month).toUpperCase()), year=String(row.year);
        if(month<0||!/^[1-9]\d{3}$/.test(year))continue;
        const date=year+'-'+String(month+1).padStart(2,'0'),value=nativeReportDecimal(row.monthlySearches);
        points.set(date,{date,index:Number(year)*12+month,value});
      }
      return [...points.values()].sort((a,b)=>a.index-b.index).slice(-24);
    }

    function monthlySparkline(points) {
      const valid=points.filter(point=>point.value!==null && Number.isFinite(Number(point.value)) && Number(point.value)>=0);
      if(!valid.length)return 'N/A';
      const width=96,height=22,start=points[0].index,span=Math.max(1,points.at(-1).index-start),max=Math.max(1,...valid.map(point=>Number(point.value)));
      let path='',previous=null;
      const dots=[];
      for(const point of valid) {
        const x=3+(point.index-start)/span*(width-6),y=height-3-Number(point.value)/max*(height-6);
        const adjacent=previous===point.index-1;
        path+=(adjacent?' L':' M')+x.toFixed(2)+' '+y.toFixed(2);
        dots.push('<circle cx="'+x+'" cy="'+y+'" r="2" fill="var(--orange)"/>');
        previous=point.index;
      }
      const label=points.map(point=>point.date+': '+(point.value??'unavailable')).join(', ');
      return '<svg width="'+width+'" height="'+height+'" viewBox="0 0 '+width+' '+height+'" role="img" aria-label="'+esc(label)+'"><title>'+esc(label)+'</title>'+
        '<path d="'+path+'" fill="none" stroke="var(--orange)" stroke-width="1.5"/>'+
        dots.join('')+'</svg>';
    }

    function planningProjection(data,meta) {
      const tool=meta.tool;
      if(/^google_keyword_(?:ideas|historical_metrics)$/.test(tool)) {
        const currency=currencyOf(data),counts=new Intl.NumberFormat(state.host.locale||'en');
        const rows=workflowRows(data.results).map(row=>{
          const metrics=row.keywordIdeaMetrics??row.keywordMetrics??{};
          const volume=nativeReportDecimal(metrics.avgMonthlySearches);
          return {keyword:row.text,volume:volume===null?null:counts.format(volume),competition:workflowLabel(metrics.competition),
            bid:planningBidRange(metrics.lowTopOfPageBidMicros,metrics.highTopOfPageBidMicros,currency),history:monthlyHistory(metrics.monthlySearchVolumes)};
        });
        const notes=[...planningCurrencyNotes(currency,rows,'bid'),'Historical estimates. Google groups close variants in historical results.'];
        return {title:'Keyword research',columns:[
          {key:'keyword',label:'Keyword'},{key:'volume',label:'Avg. monthly searches',numeric:true},{key:'competition',label:'Competition'},
          {key:'bid',label:'Top-of-page bid',numeric:true},{key:'history',label:'Monthly history'}
        ],rows,notes};
      }
      if(/^microsoft_keyword_(?:ideas|historical_metrics)$/.test(tool)) {
        const currency=currencyOf(data);
        const rows=workflowRows(data.rows).map(row=>({
          keyword:row.Keyword,competition:workflowLabel(row.Competition),bid:planningAmount(row.SuggestedBid,currency),
          history:arr(row.MonthlySearchCounts).slice(0,24).map(item=>nativeReportDecimal(item)??'N/A').join(' · ')
        }));
        return {title:'Keyword research',columns:[
          {key:'keyword',label:'Keyword'},{key:'competition',label:'Competition'},{key:'bid',label:'Suggested bid',numeric:true},
          {key:'history',label:'Monthly counts (newest first)'}
        ],rows,notes:[...planningCurrencyNotes(currency,rows,'bid'),...arr(data.notes)]};
      }
      if(/^apple_(?:search_)?suggestions$/.test(tool)) {
        const rows=workflowRows(data.result).map(row=>({
          term:row.phrase??row.keyword??row.category??row.name,
          popularity:row.searchPopularity??row.searchPopularity1to5??row.searchPopularity1to100,
          position:row.rank
        })).filter(row=>workflowText(row.term));
        if(!rows.length && arr(data.result).length)return null;
        return {title:'Keyword suggestions',columns:[{key:'term',label:'Term or category'},{key:'popularity',label:'Native popularity'},{key:'position',label:'Native rank'}],rows};
      }
      if(tool==='microsoft_keyword_traffic_estimates') {
        const currency=currencyOf(data);
        const rows=workflowRows(data.rows).flatMap(campaign=>workflowRows(campaign.AdGroupEstimates).flatMap(group=>workflowRows(group.KeywordEstimates))).flatMap(item=>{
          const term=object(item.Keyword)?item.Keyword.Text:item.Keyword;
          return Object.entries({Minimum:item.Minimum,Maximum:item.Maximum}).filter(([,value])=>object(value)).map(([bound,value])=>({
            row:[term,bound].filter(workflowText).join(' · '),clicks:value.Clicks,impressions:value.Impressions,
            cost:planningAmount(value.TotalCost,currency)
          }));
        });
        if(!rows.length&&arr(data.rows).length)return null;
        return {title:'Weekly traffic estimates',columns:[{key:'row',label:'Keyword and bound'},{key:'clicks',label:'Clicks'},
          {key:'impressions',label:'Impressions'},{key:'cost',label:'Total cost',numeric:true}],rows,notes:[...planningCurrencyNotes(currency,rows,'cost'),...arr(data.notes)]};
      }
      if(forecastNames.has(tool)) {
        const values=tool==='meta_delivery_estimate'?workflowRows(data.estimates):[object(data.value)?data.value:data];
        const first=values[0];
        if(tool==='spotify_bid_estimate' && (Object.hasOwn(first,'bid_estimate_min')||Object.hasOwn(first,'bid_estimate_max'))) {
          const currency=currencyOf(first)||currencyOf(data);
          const rows=[{bid:planningBidRange(first.bid_estimate_min,first.bid_estimate_max,currency),model:first.cost_model}];
          return {title:'Bid estimate',columns:[{key:'bid',label:'Estimated bid',numeric:true},{key:'model',label:'Cost model'}],rows,
            notes:planningCurrencyNotes(currency,rows,'bid')};
        }
        if(tool==='spotify_audience_estimate' && arr(first.audience_forecast).length) {
          const bid=object(first.bid_suggestion)?first.bid_suggestion:{},currency=currencyOf(bid);
          const suggested=planningBidRange(bid.bid_estimate_min,bid.bid_estimate_max,currency);
          const rows=workflowRows(first.audience_forecast).map(item=>({
            period:workflowLabel(item.forecast_type),
            reach:planningCountRange(item.estimated_reach_min,item.estimated_reach_max),
            impressions:planningCountRange(item.estimated_impressions_min,item.estimated_impressions_max),
            frequency:planningCountRange(item.estimated_frequency_min,item.estimated_frequency_max),
            cpm:planningBidRange(item.estimated_cpm_min,item.estimated_cpm_max,currency)
          }));
          return {title:'Audience estimate',columns:[{key:'period',label:'Period'},{key:'reach',label:'Reach',numeric:true},
            {key:'impressions',label:'Impressions',numeric:true},{key:'frequency',label:'Frequency',numeric:true},{key:'cpm',label:'CPM',numeric:true}],rows,
            notes:[...planningCurrencyNotes(currency,[...rows,{cpm:suggested}],'cpm'),
              ...(suggested===null?[]:['Suggested bid: '+[suggested,bid.cost_model].filter(workflowText).join(' ')+'.']),
              ...(typeof first.likely_to_deliver_budget==='boolean'?['Spotify expects to spend '+(first.likely_to_deliver_budget?'most of this budget.':'only part of this budget.')]:[]),
              'Estimates reflect the selected targeting and provider assumptions.']};
        }
        let missingCurrency=false;
        const rows=values.flatMap((value,index)=>{
          const currency=currencyOf(value)||currencyOf(data);
          return dataFields(value)
            .filter(field=>/audience|size|estimate|bound|minimum|maximum|lower|upper|reach|bid|impression|dau|mau|ready|status|currency/i.test(field.label)&&(typeof field.after==='boolean'||workflowText(field.after)))
            .map(field=>{
              const monetary=/(^|\s)micros?$/i.test(field.label);
              const shown=monetary?planningAmount(field.after,currency,6):typeof field.after==='boolean'?(field.after?'Yes':'No'):field.after;
              if(monetary && shown!==null && !currency)missingCurrency=true;
              return {estimate:(values.length>1?'Estimate '+(index+1)+' · ':'')+field.label,value:shown};
            });
        });
        if(!rows.length && values.length)return null;
        return {title:tool==='spotify_bid_estimate'?'Bid estimate':tool==='meta_delivery_estimate'?'Delivery estimates':'Audience estimate',
          columns:[{key:'estimate',label:'Native measure'},{key:'value',label:'Estimate'}],rows,
          notes:[...(missingCurrency?[unavailableEstimateCurrency]:[]),...(values.some(value=>value.estimate_ready===false)?['Meta marked this estimate as not ready. Request it again later.']:[]),'Estimates reflect the selected targeting and provider assumptions.']};
      }
      return null;
    }

    function renderPlanning(data,meta,projected) {
      const planning=projected||data.planning||{};
      const columns=arr(planning.columns).filter(value=>typeof value?.key==='string'&&typeof value?.label==='string').slice(0,12);
      const rows=arr(planning.rows),pageSize=100,pages=Math.max(1,Math.ceil(rows.length/pageSize));
      const args=readPageArgs(meta,'data-planning-next');
      if(!rows.length && !args && !data.truncated && !notices(data)) {
        return renderLine({title:planning.title||'Planning estimates',text:'No planning values were returned for this selection.',provider:meta.provider,details:workflowDetails(data)});
      }
      state.planningPage=Math.max(0,Math.min(state.planningPage,pages-1));
      const start=state.planningPage*pageSize,shown=rows.slice(start,start+pageSize);
      const notes=arr(planning.notes).filter(workflowText).map(note=>'<p class="notice">'+esc(note)+'</p>').join('');
      const detailHeader=projected?workflowHeader(columns.map(column=>column.label)):
        '<thead><tr>'+columns.map(column=>'<th scope="col">'+esc(column.label)+'</th>').join('')+'</tr></thead>';
      const detailRows=shown.map(row=>'<tr'+(projected?' role="row"':'')+'>'+columns.map((column,i)=>{
        const value=row&&Object.hasOwn(row,column.key)?row[column.key]:null;
        const html=column.key==='history'&&Array.isArray(value)&&projected?monthlySparkline(value):esc(value==null?'N/A':value);
        return projected?workflowCell(column.label,column.numeric?'<span class="planning-number">'+html+'</span>':html,i===0):'<td>'+html+'</td>';
      }).join('')+'</tr>').join('');
      const table=columns.length&&shown.length?'<div class="planning-scroll" tabindex="0" role="region" aria-label="Planning estimate table">'+
        (projected?'<table class="planning-table workflow-stack" role="table">':'<table class="planning-table">')+detailHeader+
        (projected?'<tbody role="rowgroup">':'<tbody>')+detailRows+'</tbody></table></div>':workflowEmpty('No planning values were returned for this selection.');
      const controls=pages>1?'<div class="planning-pages"><button type="button" data-planning-page="previous" '+(state.planningPage===0?'disabled':'')+'>Previous rows</button><span class="context">Rows '+(start+1)+'–'+(start+shown.length)+' of '+rows.length+'</span><button type="button" data-planning-page="next" '+(state.planningPage===pages-1?'disabled':'')+'>Next rows</button></div>':'';
      app.innerHTML=chrome(operationHeader(planning.title||'Planning estimates',meta.accountId,meta.provider)+notices({...data,notes:arr(data.notes).filter(note=>!arr(planning.notes).includes(note)),truncated:false})+
        '<div data-read-page-focus tabindex="-1">'+table+controls+(data.truncated?'<p class="notice">Partial native response. More estimates may exist.</p>':'')+notes+
        readPageMarkup(args,'data-planning-next','data-planning-status')+workflowDetails(data)+'</div>','Read-only estimates');
      app.querySelectorAll('[data-planning-page]').forEach(button=>button.addEventListener('click',()=>{
        if(button.disabled)return;
        state.planningPage+=button.dataset.planningPage==='next'?1:-1;
        renderPlanning(data,meta,projected);
      }));
      bindReadPage(meta,args,'data-planning-next','data-planning-status',value=>!!planningProjection(value,meta)||Array.isArray(value.planning?.rows));
    }
`;
