/**
 * Acronyms and trade names for the same equipment. Tenders use either form, so
 * any member of a group finds the others. Matching is by whole phrase inside
 * the query: "handheld NVG" also searches "handheld night vision goggles".
 */
const GROUPS: string[][] = [
  ["nvg", "night vision goggles", "night vision goggle"],
  ["nvd", "night vision device", "night vision devices"],
  ["eoss", "electro optical surveillance system"],
  ["loros", "long range observation system"],
  ["lorros", "long range reconnaissance and observation system"],
  ["ptz", "pan tilt zoom"],
  ["lrf", "laser range finder", "laser rangefinder", "laser rangefinders", "laser range finders"],
  ["lwir", "long wave infrared"],
  ["mwir", "mid wave infrared", "medium wave infrared"],
  ["hhti", "hand held thermal imager", "handheld thermal imager"],
  // Not "tws": in civil tenders "TWs" are tube wells.
  ["thermal weapon sight", "thermal weapon sights"],
  ["thermal imager", "thermal imaging camera", "thermal camera", "thermal imaging device", "heat sensing camera", "heat camera"],
  ["bfsr", "battlefield surveillance radar", "battle field surveillance radar"],
  ["uav", "unmanned aerial vehicle", "drone", "quadcopter", "rpas", "remotely piloted aircraft"],
  ["cctv", "closed circuit television"],
  // Sights RRP builds; a buyer asking for one usually considers the others.
  ["weapon sight", "rifle sight", "rifle scope", "telescopic sight"],
  ["reflex sight", "red dot sight", "holographic sight", "collimator sight"],
  ["day night sight", "day and night sight", "day cum night sight"],
  // Not "ii tube": words are matched separately, and "II" is a numeral in titles.
  ["image intensifier", "image intensifier tube", "image intensifier tubes"],
  ["pids", "perimeter intrusion detection system"],
  ["anpr", "automatic number plate recognition"],
];

export function expandAliases(normalizedQuery: string): string[] {
  const out = new Set([normalizedQuery]);
  for (const group of GROUPS) {
    let padded = ` ${normalizedQuery} `;
    const [present, ...repeats] = group.filter((term) => padded.includes(` ${term} `)).sort((a, b) => b.length - a.length);
    if (!present) continue;
    // "night vision goggles (nvg)" says one thing twice; requiring both forms
    // would miss tenders that use only one.
    for (const repeat of repeats) if (!present.includes(repeat)) padded = padded.replace(` ${repeat} `, " ");
    out.add(padded.trim());
    for (const term of group) if (term !== present) out.add(padded.replace(` ${present} `, ` ${term} `).trim());
  }
  return [...out];
}
