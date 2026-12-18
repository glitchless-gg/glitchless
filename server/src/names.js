// A game's own words as the keys of plain objects: event, counter, level and attribute names, death causes, versions.
//
// Every object inherits members, so `counts[word]` finds one when the game's word is "constructor" or "toString", and
// Object.prototype itself when it is "__proto__". Writing inside what it found changed every object in the process, and
// the lake's compactor folds every game in one: a counter named "__proto__" put counts on Object.prototype that later
// showed up in other games' numbers (18 December 2026). Reading one as a number stored its source text as a count.
//
// So a word is read with own(), counted with bump(), and given an object or a list with slot(). All three keep words
// like "constructor" as plain names and leave "__proto__" out. Maps (`new Map()`) need none of this, and neither does a
// fixed table of ours that a game's or a request's word is looked up in (STORES, SESSION_SPLITS): those are written
// `{ __proto__: null, … }`, an object that inherits nothing.

// The object's own value under k, never one it inherits; undefined when there is no object.
export function own(o, k) {
  return o != null && Object.hasOwn(o, k) ? o[k] : undefined;
}

// Adds n to the count under k. An inherited member isn't a number, so it counts from 0; setting "__proto__" to a number
// does nothing.
export function bump(counts, k, n = 1) {
  const have = counts[k];
  counts[k] = (typeof have === 'number' ? have : 0) + n;
}

// What o keeps under k, made by make() the first time. "__proto__" gets one that o doesn't keep, so what is written to
// it goes nowhere.
export function slot(o, k, make) {
  if (Object.hasOwn(o, k)) return o[k];
  const made = make();
  if (k !== '__proto__') o[k] = made;
  return made;
}
