export function isWorkSession(id, row, soulId, internalIds, soulPreset) {
  if (!id || !row || id === soulId || internalIds.has(id) || row.parentId || row.parent_session_id || row.origin === 'subagent' ||
      row.activity_type || row.metadata?.activity_type) return false;
  const structural = [row.origin, row.kind, row.type, row.role, row.slot,
    row.projectionValues?.agentPreset, row.agentPreset, row.preset, row.presetId, row.agentPresetId,
    row.metadata?.role, row.metadata?.slot, row.metadata?.kind, row.metadata?.presetId, row.metadata?.agentPreset,
    row.tags, row.metadata?.tags].flat();
  const internalRe = /(?:^|[^a-z])(?:soul|activity|group[\s_-]*notes?|coord(?:ination|inator)?)(?:[^a-z]|$)/i;
  if (structural.some(value => [value, value?.id, value?.name, value?.role]
    .some(marker => typeof marker === 'string' && (marker === soulPreset || internalRe.test(marker))))) return false;
  const titles = [id, row.title, row.displayTitle];
  return !titles.some(value => {
    if (typeof value !== 'string') return false;
    const trimmed = value.trim();
    return trimmed === soulPreset || trimmed === '大肥鱼主会话' || trimmed === '手机活动会话';
  });
}
