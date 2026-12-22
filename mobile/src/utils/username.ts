const ADJECTIVES = [
  'Quiet',
  'Silver',
  'Brisk',
  'Velvet',
  'Amber',
  'Swift',
  'Misty',
  'Cosmic',
  'Solar',
  'Lunar',
  'Crisp',
  'Warm',
  'Calm',
  'Hazy',
  'Indigo',
  'Slate',
  'Coral',
  'Frost',
  'Bright',
  'Gentle',
] as const;

const NOUNS = [
  'Comet',
  'Otter',
  'Falcon',
  'Fox',
  'Lantern',
  'Harbor',
  'Pine',
  'Sparrow',
  'Wave',
  'Beacon',
  'Cloud',
  'Maple',
  'Drift',
  'Echo',
  'Finch',
  'Quartz',
  'Willow',
  'Robin',
  'Horizon',
  'Pebble',
] as const;

export function generateUsername(): string {
  const adjective = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)];
  const noun = NOUNS[Math.floor(Math.random() * NOUNS.length)];
  const suffix = Math.floor(10 + Math.random() * 90);
  return `${adjective}${noun}${suffix}`;
}
