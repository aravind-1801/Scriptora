/**
 * Canonical Production Category badge colors & icons shared by
 * Production Tools -> Script Breakdown and Intelligence -> Production findings.
 */
export const PRODUCTION_CATEGORY_STYLES = Object.freeze({
  Cast: {
    label: 'Cast',
    icon: 'person',
    badgeClass: 'bg-blue-50 text-blue-700 border border-blue-200',
  },
  Locations: {
    label: 'Location',
    icon: 'location_on',
    badgeClass: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
  },
  Props: {
    label: 'Props',
    icon: 'inventory_2',
    badgeClass: 'bg-amber-50 text-amber-800 border border-amber-200',
  },
  Vehicles: {
    label: 'Vehicle',
    icon: 'commute',
    badgeClass: 'bg-violet-50 text-violet-700 border border-violet-200',
  },
  Costumes: {
    label: 'Costume',
    icon: 'checkroom',
    badgeClass: 'bg-pink-50 text-pink-700 border border-pink-200',
  },
  'Practical FX': {
    label: 'Practical FX',
    icon: 'science',
    badgeClass: 'bg-orange-50 text-orange-700 border border-orange-200',
  },
  Stunts: {
    label: 'Stunts',
    icon: 'sports_kabaddi',
    badgeClass: 'bg-rose-50 text-rose-700 border border-rose-200',
  },
  Animals: {
    label: 'Animal',
    icon: 'pets',
    badgeClass: 'bg-teal-50 text-teal-700 border border-teal-200',
  },
  Sound: {
    label: 'Sound',
    icon: 'music_note',
    badgeClass: 'bg-indigo-50 text-indigo-700 border border-indigo-200',
  },
  'Hair & Makeup': {
    label: 'Hair & Makeup',
    icon: 'face',
    badgeClass: 'bg-fuchsia-50 text-fuchsia-700 border border-fuchsia-200',
  },
});

export function getProductionCategoryStyle(category) {
  return PRODUCTION_CATEGORY_STYLES[category] || {
    label: String(category || 'Element'),
    icon: 'label',
    badgeClass: 'bg-slate-100 text-slate-700 border border-slate-200',
  };
}

export function formatSceneListLabel(scenes = []) {
  const nums = [...new Set((Array.isArray(scenes) ? scenes : []).map(Number).filter(n => Number.isFinite(n) && n > 0))].sort((a, b) => a - b);
  if (nums.length === 0) return 'Scene 1';
  if (nums.length === 1) return `Scene ${nums[0]}`;
  return `Scenes ${nums.join(', ')}`;
}

export function formatSceneCountLabel(count) {
  const n = Number(count || 0);
  return `${n} ${n === 1 ? 'scene' : 'scenes'}`;
}
