import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { describe,expect,it,vi } from 'vitest';
import { AuditLog,createContext,DEFAULT_POLICY,PendingStore,PolicyEngine,withProjectRouting } from '@adport/core';
import { InMemoryTransport } from '@modelcontextprotocol/client';
import { pinterestTools } from '../../pinterest/src/tools.js';
import { campaignBudgetFixture,CB_ACCOUNT,CB_CAMPAIGN } from '../../pinterest/test/campaign-budget-fixture.js';
import { createMcpServer } from '../src/index.js';
import { ADPORT_UI_HTML } from '../src/ui/index.js';
import { expectChangeCard } from './widget-harness.js';
import { testClient } from './test-client.js';

// Actual registry/policy/MCP transport with synthetic native responses and host
// bridges. This is separate from real Claude/ChatGPT and native API verification.
describe('Pinterest campaign budget SDK/widgets',()=>{
  it.each(['openai','mcp'] as const)('reviews explicit average mode, nominal money and unchanged status through %s',async bridge=>{
    const f=campaignBudgetFixture(),dir=await mkdtemp(join(tmpdir(),'pinterest-budget-widget-')),project='b310e750-d001-4427-8184-09bd05920e01',scope={project_id:project,account_id:CB_ACCOUNT},base=await createContext({engine:new PolicyEngine(DEFAULT_POLICY,new PendingStore(join(dir,'pending')),new AuditLog(join(dir,'audit'))),providerModules:[{provider:f.provider,tools:pinterestTools(f.provider)}]}),runtime=withProjectRouting(base,{list:async()=>[{id:project,name:'Adport',organization_name:'QA',role:'owner',providers:['pinterest']}],resolve:async id=>{expect(id).toBe(project);return base;}}),server=createMcpServer({runtime,catalog:{profile:'full',providers:null},scopes:['tools:read','tools:write']}),host=testClient('pinterest-budget-widget-qa'),[ct,st]=InMemoryTransport.createLinkedPair();await server.connect(st);await host.connect(ct);const doms:JSDOM[]=[],results=new Map<string,any>();
    const call=async(name:string,args:Record<string,unknown>)=>{const result=await host.callTool({name,arguments:args});expect(result.isError).not.toBe(true);expect(JSON.stringify(result)).not.toContain('PRIVATE-LINK');return result;},callTool=vi.fn(async(name:string,args:Record<string,unknown>)=>{const result=await call(name,args);results.set(name,result);return result;});
    const mount=(result:unknown)=>{const dom=new JSDOM(ADPORT_UI_HTML,{runScripts:'dangerously',url:'https://widget.example.test',beforeParse(window){if(bridge==='openai')Object.defineProperty(window,'openai',{value:{callTool,notifyIntrinsicHeight(){}}});}});doms.push(dom);if(bridge==='mcp')vi.spyOn(dom.window.parent,'postMessage').mockImplementation(message=>{if(message.method==='tools/call')void callTool(message.params.name,message.params.arguments).then(result=>dom.window.dispatchEvent(new dom.window.MessageEvent('message',{source:dom.window.parent,data:{jsonrpc:'2.0',id:message.id,result}})));});dom.window.dispatchEvent(new dom.window.MessageEvent('message',{source:dom.window.parent,data:{jsonrpc:'2.0',method:'ui/notifications/tool-result',params:result}}));return dom.window.document.querySelector('main')!;};
    const approve=async(view:HTMLElement,name:string,args:Record<string,unknown>,count:number)=>{view.querySelector<HTMLButtonElement>('[data-approve]')!.dispatchEvent(new view.ownerDocument.defaultView!.KeyboardEvent('keydown',{key:' ',bubbles:true}));await vi.waitFor(()=>expect(view.querySelector('.operation-status')?.textContent).toBe('Applied with warnings'),{timeout:3000});expect(f.writes()).toHaveLength(count);expect(callTool).toHaveBeenLastCalledWith(name,{...args,pending_operation_id:expect.any(String)});expect(Reflect.get(view.ownerDocument.defaultView!,'executed')).toBeUndefined();};
    try{
      const names=['pinterest_campaign_budget_context','pinterest_set_campaign_daily_budget','pinterest_create_campaign'],tools=(await host.listTools()).tools;for(const name of names)expectChangeCard(tools.find(tool=>tool.name===name));
      const context=await call('pinterest_campaign_budget_context',{...scope,campaign_id:CB_CAMPAIGN}),read=mount(context);expect(read.textContent).toContain('FIXED');expect(read.querySelector('[data-approve]')).toBeNull();
      const args={...scope,campaign_id:CB_CAMPAIGN,expected_context_hash:(context.structuredContent as any).context_hash,daily_budget_mode:'AVERAGE',budget_micros:110_000_000,acknowledge_variable_daily_spend:true,acknowledge_averaging_reset:true},preview=await call('pinterest_set_campaign_daily_budget',args),view=mount(preview);expect(f.writes()).toHaveLength(0);for(const label of ['Budget mode','FIXED','AVERAGE','Configured daily average','PAUSED','does not guarantee it'])expect(view.textContent).toContain(label);await approve(view,'pinterest_set_campaign_daily_budget',args,1);expect(results.get('pinterest_set_campaign_daily_budget').structuredContent.result.details).toMatchObject({configuration_readback:'VERIFIED',status:'PAUSED',budget_mode:'AVERAGE',omitted_configuration_preserved:true,daily_delivery_ceiling_verified:false});
      const createArgs={...scope,...f.create,budget_type:'DAILY',name:'QA <script>globalThis.executed=true</script>',status:'ACTIVE'},createPreview=await call('pinterest_create_campaign',createArgs),createView=mount(createPreview);expect(f.writes()).toHaveLength(1);expect(createView.textContent).toContain('Average daily');expect(createView.textContent).toContain('PAUSED');await approve(createView,'pinterest_create_campaign',createArgs,2);expect(results.get('pinterest_create_campaign').structuredContent.result.details).toMatchObject({status:'PAUSED',budget_mode:'AVERAGE',configuration_readback:'VERIFIED'});
    }finally{doms.forEach(dom=>dom.window.close());await host.close();await server.close();await rm(dir,{recursive:true,force:true});}
  },20_000);
});
