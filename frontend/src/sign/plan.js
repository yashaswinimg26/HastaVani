/**
 * plan.js - turns the backend's sign sequence (result of /api/isl) into things the avatar can play.
 *
 * For each unit from the backend:
 *   kind "sign" and a word sign exists in the library  -> play that sign
 *   kind "sign" without a word sign                    -> fingerspell the word (what Sign-Kit does)
 *   kind "fingerspell" (names, unknown nouns)          -> fingerspell the letters
 *   kind "number" / "missing" / anything else          -> nothing to play; reported as "skipped"
 *
 * The result has two views of the same plan:
 *   chips  - one per backend unit, for the on-screen sequence (status says how it will be shown)
 *   items  - one per animation to play, in order, each pointing back at its chip
 */

import { clipKeyFor } from "./clips.js";

const LETTER = /^[A-Z]$/;

export function lettersOf(text) {
  return [...String(text).toUpperCase()].filter((c) => LETTER.test(c));
}

/**
 * signMap (public/signs/sign_map.json) says, per sign token, which animation asset plays it.
 * An entry's asset {type:"word", key} must exist in the library; if it does not, the token is treated as
 * having NO animation (never guessed).  Without a signMap the library's word names are used directly.
 */
export function assetFor(gloss, library, signMap) {
  if (!signMap) return library.words[gloss] ? { key: gloss, verified: false } : null;
  const e = signMap.tokens?.[gloss];
  if (!e || !e.asset || e.asset.type !== "word") return null;
  if (!library.words[e.asset.key]) return null;
  return { key: e.asset.key, verified: !!e.verified, source: e.source };
}

export function planSequence(isl, library, signMap, clipIndex = null) {
  const chips = [];
  const items = [];

  const addWord = (chipIndex, name, key) =>
    items.push({ chip: chipIndex, kind: "word", name, label: name, steps: library.words[key].steps });

  const addSpelling = (chipIndex, letters) => {
    letters.forEach((l) => items.push({ chip: chipIndex, kind: "letter", name: l, label: l, steps: library.letters[l].steps }));
  };

  for (const u of isl?.signs ?? []) {
    const idx = chips.length;
    const chip = { gloss: u.gloss, source: u.source ?? u.gloss, backendKind: u.kind, status: "", label: u.gloss };

    const asset = u.kind === "sign" ? assetFor(u.gloss, library, signMap) : null;
    if (asset) {
      chip.status = "sign";
      chip.verified = asset.verified;
      chip.reason = asset.verified ? "verified animation" : "animation available, not yet checked by an ISL signer";
      addWord(idx, u.gloss, asset.key);
    } else if (u.kind === "sign" && clipKeyFor(u.gloss, clipIndex)) {
      const key = clipKeyFor(u.gloss, clipIndex);
      chip.status = "sign";
      chip.verified = false;
      chip.reason = "recorded motion, not yet checked by an ISL signer";
      items.push({ chip: idx, kind: "clip", name: u.gloss, label: u.gloss, clipKey: key, steps: [] });
    } else if (u.kind === "sign" || u.kind === "fingerspell") {
      const letters = u.kind === "fingerspell" ? (u.letters ?? []).map((c) => c.toUpperCase()).filter((c) => LETTER.test(c)) : lettersOf(u.gloss);
      if (letters.length === 0) {
        chip.status = "skipped";
        chip.reason = "nothing to fingerspell";
      } else {
        chip.status = "fingerspelled";
        chip.label = letters.join("-");
        chip.reason = u.kind === "sign" ? "no sign for this word in the sign library yet" : "name / unknown word";
        addSpelling(idx, letters);
      }
    } else if (u.kind === "number") {
      chip.status = "skipped";
      chip.reason = "the sign library has no number signs yet";
    } else {
      chip.status = "skipped";
      chip.reason = "no sign available";
    }
    chips.push(chip);
  }
  return { chips, items };
}

/** What the avatar can sign today: used for the "available signs" list. */
export function summarize(library) {
  return { words: Object.keys(library.words).sort(), letters: Object.keys(library.letters).sort() };
}

/** A clip that could not be loaded is replaced by fingerspelling (never silently dropped). */
export function spellingFor(item, library) {
  return lettersOf(item.name).filter((l) => library.letters[l]).map((l) => ({ chip: item.chip, kind: "letter", name: l, label: l, steps: library.letters[l].steps }));
}
