import { createAvatar } from '@dicebear/core';
import * as notionists from '@dicebear/notionists';

// Curated initial seed list giving high visual variety matching image.png
export const CURATED_AVATAR_SEEDS: string[] = [
  'turban-scholar-1',
  'urban-runner-2',
  'sunglasses-cool-3',
  'smart-casual-4',
  'scientist-chic-5',
  'pointing-mentor-6',
  'hoodie-coder-7',
  'curly-dreamer-8',
  'polka-designer-9',
  'aviator-analyst-10',
  'bangs-creator-11',
  'backpack-traveler-12',
  'formal-tie-13',
  'open-smile-14',
  'punk-spiky-15',
  'dark-shades-16',
  'curly-lightning-17',
  'ponytail-peace-18',
  'glasses-writer-19',
  'bearded-architect-20',
  'beret-artist-21',
  'casual-jacket-22',
  'short-bob-23',
  'curly-beard-24',
];

/**
 * Generates an SVG Data URI for a given seed using the Notionists avatar kit
 */
export function generateNotionistAvatar(seed: string): string {
  try {
    const avatar = createAvatar(notionists, {
      seed,
      backgroundColor: ['transparent'],
    });
    return avatar.toDataUri();
  } catch (err) {
    console.error('Failed to generate avatar for seed:', seed, err);
    // Fallback simple svg data uri
    return `data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><circle cx="32" cy="32" r="30" fill="%23ededef"/><text x="32" y="38" font-size="20" text-anchor="middle" fill="%23666">AI</text></svg>`;
  }
}

/**
 * Generates a batch of avatars (18 by default for 3 rows x 6 columns)
 */
export function generateAvatarBatch(
  count = 18,
  seedOffset = 0
): { id: string; url: string; seed: string }[] {
  const result: { id: string; url: string; seed: string }[] = [];

  for (let i = 0; i < count; i++) {
    const seedIndex = (seedOffset + i) % CURATED_AVATAR_SEEDS.length;
    const baseSeed = CURATED_AVATAR_SEEDS[seedIndex] || `agent-seed-${seedOffset}-${i}`;
    const seed = seedOffset > 0 ? `${baseSeed}-${seedOffset}` : baseSeed;
    result.push({
      id: `avatar-${i}-${seed}`,
      seed,
      url: generateNotionistAvatar(seed),
    });
  }

  return result;
}

/**
 * Generates random fresh avatars
 */
export function generateRandomAvatarBatch(count = 18): { id: string; url: string; seed: string }[] {
  const result: { id: string; url: string; seed: string }[] = [];
  for (let i = 0; i < count; i++) {
    const randomSeed = `notion-${Math.random().toString(36).substring(2, 9)}-${i}`;
    result.push({
      id: `random-${i}-${randomSeed}`,
      seed: randomSeed,
      url: generateNotionistAvatar(randomSeed),
    });
  }
  return result;
}
