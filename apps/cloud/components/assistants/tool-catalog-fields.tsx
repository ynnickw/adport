'use client';

import { useId, useState } from 'react';
import { type ToolCategory, type ToolSelection, type ToolProvider } from '@adport/core/tool-catalog';
import { isLaunchedProvider } from '@/lib/connections/providers';
import { CLOUD_PROVIDERS } from '@/lib/types';
import { Button, Checkbox } from '../ui/controls';
import { InfoTooltip } from '../ui/info-tooltip';
import { Provider } from '../ui/ui';
import { SPECIALIST_CATEGORY_OPTIONS, standardToolSelection, TOOL_PROFILE_OPTIONS } from '@/lib/mcp/tool-selection';

export function ToolCatalogFields({ initialSelection, suggestedProviders, disabled = false, manage = false, onSelectionChange }: {
  initialSelection: ToolSelection; disabled?: boolean; manage?: boolean; onSelectionChange?: (selection: ToolSelection) => void;
  suggestedProviders?: readonly ToolProvider[];
}) {
  const platformControlsId = useId();
  const categoryControlsId = useId();
  const [profile, setProfile] = useState(initialSelection.profile);
  const [allPlatforms, setAllPlatforms] = useState(initialSelection.providers === null);
  const [customProviders, setCustomProviders] = useState<readonly ToolProvider[]>();
  const [categories, setCategories] = useState<readonly ToolCategory[]>(initialSelection.categories ?? []);
  const [editingPlatforms, setEditingPlatforms] = useState(false);
  const [editingCategories, setEditingCategories] = useState((initialSelection.categories?.length ?? 0) > 0);
  const chosen = customProviders ?? initialSelection.providers ?? [];
  const providers = allPlatforms ? null : chosen;
  function emit(nextProfile: ToolSelection['profile'], nextProviders: ToolSelection['providers'], nextCategories: readonly ToolCategory[]) {
    onSelectionChange?.(nextCategories.length
      ? { profile: nextProfile, providers: nextProviders, categories: nextCategories }
      : { profile: nextProfile, providers: nextProviders });
  }
  function updateProfile(next: ToolSelection['profile']) {
    const nextCats = next === 'reporting' ? categories : categories.filter(c => c !== 'campaigns');
    setProfile(next);
    setCategories(nextCats);
    emit(next, providers, nextCats);
  }
  function updatePlatforms(next: ToolSelection['providers'], nextProfile = profile, nextCats = categories) {
    setAllPlatforms(next === null);
    if (next !== null) setCustomProviders(next);
    emit(nextProfile, next, nextCats);
  }
  function toggle(provider: ToolProvider, checked: boolean) {
    const next = checked ? [...chosen, provider] : chosen.filter(value => value !== provider);
    updatePlatforms(next);
  }
  function toggleCategory(category: ToolCategory, checked: boolean) {
    const next = checked ? [...categories, category] : categories.filter(value => value !== category);
    setCategories(next);
    emit(profile, providers, next);
  }
  function useStandard() {
    const selection = standardToolSelection({ profile, providers }, suggestedProviders);
    setProfile(selection.profile);
    setCategories([]);
    updatePlatforms(selection.providers, selection.profile, []);
  }
  const availableCategories = SPECIALIST_CATEGORY_OPTIONS.filter(option =>
    profile === 'reporting' || option.value !== 'campaigns');
  const platformSummary = providers === null ? 'All platforms' : providers.length ? `${providers.length} selected` : 'None selected';
  return <div className={`assistant-access-fields${manage ? '' : ' tool-catalog-fields'}`}>
    <fieldset className="assistant-access-field" disabled={disabled}>
      <legend>Tool access</legend>
      <div className="assistant-profile-options">
        {TOOL_PROFILE_OPTIONS.map(option => <div className="assistant-profile-option" key={option.value}>
          <label className="assistant-radio-card">
            <input type="radio" name="tool_profile" value={option.value} checked={profile === option.value} onChange={() => updateProfile(option.value)} />
            <strong>{option.label}</strong>
          </label>
          <InfoTooltip label={`About ${option.label} access`}>{option.details}</InfoTooltip>
        </div>)}
      </div>
      {manage && profile === 'full' ? <Button className="link-button assistant-use-standard" type="button" onClick={useStandard}>Use Standard</Button> : null}
    </fieldset>
    {profile !== 'full' ? <div className="tool-platform-field">
      <div className="tool-platform-header">
        <span className="field-label">Specialist categories <InfoTooltip label="About specialist categories">Unlock specific workflow areas such as Audiences or Measurement without loading all Full-profile tools.</InfoTooltip></span>
        <div className="tool-platform-summary">
          <span>{categories.length ? `${categories.length} selected` : 'None'}</span>
          <Button type="button" className="link-button" disabled={disabled}
            aria-expanded={editingCategories} aria-controls={categoryControlsId}
            onClick={() => setEditingCategories(value => !value)}>{editingCategories ? 'Done' : 'Edit categories'}</Button>
        </div>
      </div>
      {categories.map(category => <input key={category} type="hidden" name="tool_categories" value={category} />)}
      <div id={categoryControlsId} hidden={!editingCategories}>
        {editingCategories ? <fieldset className="assistant-access-field" disabled={disabled}>
          <legend className="sr-only">Specialist category selection</legend>
          <div className="tool-platform-options assistant-platform-options">{availableCategories.map(option => <label className="tool-platform-option" key={option.value}>
            <Checkbox checked={categories.includes(option.value)} onChange={event => toggleCategory(option.value, event.target.checked)} /><span>{option.label}</span>
          </label>)}</div>
        </fieldset> : null}
      </div>
    </div> : null}
    <div className="tool-platform-field">
      <div className="tool-platform-header">
        <span className="field-label">Platforms <InfoTooltip label="About platform access">The assistant receives tools for the selected platforms. Accounts must be enabled in each project. All platforms also includes tools added in the future.</InfoTooltip></span>
        {!manage ? <div className="tool-platform-summary"><span>{platformSummary}</span><Button type="button" className="link-button" disabled={disabled}
          aria-expanded={editingPlatforms} aria-controls={platformControlsId} onClick={() => setEditingPlatforms(value => !value)}>{editingPlatforms ? 'Done' : 'Edit platforms'}</Button></div> : null}
      </div>
      <input type="hidden" name="tool_platform_mode" value={allPlatforms ? 'all' : 'selected'} />
      {providers?.map(provider => <input key={provider} type="hidden" name="tool_providers" value={provider} />)}
      <div id={platformControlsId} hidden={!manage && !editingPlatforms}>
        {manage || editingPlatforms ? <fieldset className="assistant-access-field" disabled={disabled}>
          <legend className="sr-only">Platform selection</legend>
          <div className="assistant-platform-mode">
            <label className="assistant-radio-card"><input type="radio" name={`${platformControlsId}-mode`} checked={allPlatforms} onChange={() => updatePlatforms(null)} /><span>All platforms</span></label>
            <label className="assistant-radio-card"><input type="radio" name={`${platformControlsId}-mode`} checked={!allPlatforms} onChange={() => updatePlatforms(chosen)} /><span>Choose platforms</span></label>
          </div>
          {!allPlatforms ? <div className="tool-platform-options assistant-platform-options">{CLOUD_PROVIDERS.filter(provider => isLaunchedProvider(provider) || chosen.includes(provider)).map(provider => <label className="tool-platform-option" key={provider}>
            <Checkbox checked={chosen.includes(provider)} onChange={event => toggle(provider, event.target.checked)} /><Provider name={provider} />
          </label>)}</div> : null}
          {providers?.length === 0 ? <p className="field-hint">No platform tools will be available.</p> : null}
        </fieldset> : null}
      </div>
    </div>
  </div>;
}
