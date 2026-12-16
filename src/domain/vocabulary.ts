import { SEED_LOCATIONS, type AmbryDoc } from "../types";

export type OrganizationField = "location" | "category";
export const vocabularyKey = (value: string): string => value.trim().toLowerCase();

/** Preserve spelling of the first existing value; matching is not item-name matching. */
export function uniqueVocabulary(values: string[]): string[] {
  const seen = new Set<string>();
  return values.flatMap((value) => {
    const trimmed = value.trim();
    const key = vocabularyKey(value);
    if (key === "" || seen.has(key)) return [];
    seen.add(key);
    return [trimmed];
  });
}

/** Suggestions never declare shelves or create empty location cards. */
export function locationSuggestions(doc: AmbryDoc): string[] {
  return doc.settings.location_suggestions ?? SEED_LOCATIONS;
}

export function organizationValues(doc: AmbryDoc, field: OrganizationField, suggestions = false): string[] {
  const values = doc.items.filter((item) => item.deleted_at === null)
    .flatMap((item) => item[field] === null ? [] : [item[field]!]);
  if (field === "location") {
    values.push(...doc.settings.declared_locations);
    if (suggestions) values.push(...locationSuggestions(doc));
  }
  return uniqueVocabulary(values);
}

export interface RenamePlan {
  name: string;
  ids: string[];
  liveCount: number;
  deletedCount: number;
  declaredLocations: string[];
  suggestions: string[];
  changed: boolean;
}

/** Validate every collision before writing, including names held only by deleted items. */
export function planVocabularyRename(doc: AmbryDoc, field: OrganizationField, from: string, to: string): RenamePlan {
  const key = vocabularyKey(from);
  const name = to.trim();
  if (name === "") throw new Error("Enter a name.");
  const all = doc.items.flatMap((item) => item[field] === null ? [] : [item[field]!]);
  if (field === "location") all.push(...doc.settings.declared_locations, ...locationSuggestions(doc));
  if (key === "" || !all.some((value) => vocabularyKey(value) === key)) {
    throw new Error("This name is no longer available. Close this form and choose it again.");
  }
  const target = vocabularyKey(name);
  const duplicate = all.find((value) => vocabularyKey(value) !== key && vocabularyKey(value) === target);
  if (duplicate !== undefined) throw new Error(`${duplicate.trim()} already exists. Choose a different name.`);
  const affected = doc.items.filter((item) => item[field] !== null && vocabularyKey(item[field]!) === key);
  const replace = (values: string[]) => uniqueVocabulary(values.map((value) => vocabularyKey(value) === key ? name : value));
  const declaredLocations = field === "location" ? replace(doc.settings.declared_locations) : doc.settings.declared_locations;
  const suggestions = field === "location" ? replace(locationSuggestions(doc)) : locationSuggestions(doc);
  const ids = affected.filter((item) => item[field] !== name).map((item) => item.id);
  const changed = ids.length > 0 || (field === "location" && (
    JSON.stringify(declaredLocations) !== JSON.stringify(doc.settings.declared_locations) ||
    JSON.stringify(suggestions) !== JSON.stringify(locationSuggestions(doc))
  ));
  return { name, ids, liveCount: affected.filter((item) => item.deleted_at === null).length,
    deletedCount: affected.filter((item) => item.deleted_at !== null).length, declaredLocations, suggestions, changed };
}
