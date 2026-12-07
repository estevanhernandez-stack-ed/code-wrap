import { createHash } from 'node:crypto';

const ADJECTIVES = [
  'Amber', 'Azure', 'Black', 'Blue', 'Bronze', 'Brown', 'Coral', 'Crimson',
  'Golden', 'Green', 'Grey', 'Indigo', 'Ivory', 'Jade', 'Lilac', 'Maroon',
  'Olive', 'Orange', 'Pink', 'Purple', 'Red', 'Scarlet', 'Silver', 'Teal',
  'Violet', 'White', 'Yellow', 'Copper', 'Cotton', 'Granite', 'Iron', 'Linen',
  'Marble', 'Paper', 'Pearl', 'Sandy', 'Silken', 'Steel', 'Stone', 'Velvet',
  'Wooden', 'Woolen', 'Breezy', 'Cloudy', 'Dusty', 'Foggy', 'Frosty', 'Misty',
  'Rainy', 'Snowy', 'Stormy', 'Sunny', 'Windy', 'Autumn', 'Summer', 'Winter',
  'Spring', 'Dawn', 'Dusk', 'Gentle', 'Quiet', 'Bright', 'Calm', 'Clear',
];

const NOUNS = [
  'Badger', 'Beaver', 'Bison', 'Camel', 'Cat', 'Deer', 'Dolphin', 'Fox',
  'Gecko', 'Hare', 'Heron', 'Horse', 'Koala', 'Lemur', 'Lion', 'Llama',
  'Lynx', 'Moose', 'Otter', 'Panda', 'Seal', 'Tiger', 'Walrus', 'Wolf',
  'Crane', 'Eagle', 'Falcon', 'Finch', 'Goose', 'Hawk', 'Ibis', 'Jay',
  'Lark', 'Owl', 'Parrot', 'Pelican', 'Raven', 'Robin', 'Sparrow', 'Swan',
  'Swift', 'Wren', 'Birch', 'Cedar', 'Elm', 'Fir', 'Hazel', 'Juniper',
  'Larch', 'Maple', 'Oak', 'Pine', 'Poplar', 'Spruce', 'Willow', 'Yew',
  'Aspen', 'Alder', 'Beech', 'Cypress', 'Laurel', 'Palm', 'Rowan', 'Sequoia',
];

// FROZEN: do not edit, reorder or resize the two word lists above. Merge re-derives pseudonyms
// from ids, so any change re-names every old events file and breaks cross-machine agreement.
/** Same project id gives the same pseudonym on every machine. */
export function pseudonym(id: string): string {
  const h = createHash('sha256').update(id).digest();
  return `Project ${ADJECTIVES[h[0] % 64]} ${NOUNS[h[1] % 64]}`;
}

const HASHED_TAG = /^tag-[0-9a-f]{12}$/;
/** Tag names can carry product names; hash them. Idempotent. */
export const maskTagName = (name: string): string =>
  HASHED_TAG.test(name) ? name : `tag-${createHash('sha256').update(name).digest('hex').slice(0, 12)}`;

const PSEUDONYM = /^Project [A-Z][a-z]+ [A-Z][a-z]+$/;
export const isPseudonym = (name: string): boolean => PSEUDONYM.test(name) && ADJECTIVES.includes(name.split(' ')[1]) && NOUNS.includes(name.split(' ')[2]);
