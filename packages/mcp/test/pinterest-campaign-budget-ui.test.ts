import { describe,expect,it,vi } from 'vitest';
import { pinterestTools } from '../../pinterest/src/tools.js';
import { campaignBudgetFixture,CB_ACCOUNT,CB_CAMPAIGN } from '../../pinterest/test/campaign-budget-fixture.js';
import { connectedCards, project } from './connected-cards.js';

// Actual registry/policy/MCP transport with synthetic native responses and host
// bridges. This is separate from real Claude/ChatGPT and native API verification.
describe('Pinterest campaign budget SDK/widgets',()=>{
  it('reviews explicit average mode, nominal money and unchanged status', async () => {
    const f = campaignBudgetFixture(), scope = { project_id: project, account_id: CB_ACCOUNT };
    const { call, callTool, results, mount } = await connectedCards({ provider: f.provider, tools: pinterestTools(f.provider) }, { bridge: 'mcp', privateText: 'PRIVATE-LINK' });
    const approve=async(view:HTMLElement,name:string,args:Record<string,unknown>,count:number)=>{view.querySelector<HTMLButtonElement>('[data-approve]')!.dispatchEvent(new view.ownerDocument.defaultView!.MouseEvent('click', { bubbles: true }));await vi.waitFor(()=>expect(view.querySelector('.operation-status')?.textContent).toBe('Applied with warnings'),{timeout:3000});expect(f.writes()).toHaveLength(count);expect(callTool).toHaveBeenLastCalledWith(name,{...args,pending_operation_id:expect.any(String)});expect(Reflect.get(view.ownerDocument.defaultView!,'executed')).toBeUndefined();};
    const context=await call('pinterest_campaign_budget_context',{...scope,campaign_id:CB_CAMPAIGN}),read=mount(context);expect(read.textContent).toContain('FIXED');expect(read.querySelector('[data-approve]')).toBeNull();
    const args={...scope,campaign_id:CB_CAMPAIGN,expected_context_hash:(context.structuredContent as any).context_hash,daily_budget_mode:'AVERAGE',budget_micros:110_000_000,acknowledge_variable_daily_spend:true,acknowledge_averaging_reset:true},preview=await call('pinterest_set_campaign_daily_budget',args),view=mount(preview);expect(f.writes()).toHaveLength(0);for(const label of ['Budget mode','FIXED','AVERAGE','Configured daily average','PAUSED','does not guarantee it'])expect(view.textContent).toContain(label);await approve(view,'pinterest_set_campaign_daily_budget',args,1);expect(results.get('pinterest_set_campaign_daily_budget').structuredContent.result.details).toMatchObject({configuration_readback:'VERIFIED',status:'PAUSED',budget_mode:'AVERAGE',omitted_configuration_preserved:true,daily_delivery_ceiling_verified:false});
    const createArgs={...scope,...f.create,budget_type:'DAILY',name:'QA <script>globalThis.executed=true</script>',status:'ACTIVE'},createPreview=await call('pinterest_create_campaign',createArgs),createView=mount(createPreview);expect(f.writes()).toHaveLength(1);expect(createView.textContent).toContain('Average daily');expect(createView.textContent).toContain('PAUSED');await approve(createView,'pinterest_create_campaign',createArgs,2);expect(results.get('pinterest_create_campaign').structuredContent.result.details).toMatchObject({status:'PAUSED',budget_mode:'AVERAGE',configuration_readback:'VERIFIED'});
  },20_000);
});
