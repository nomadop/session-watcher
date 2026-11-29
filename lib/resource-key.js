// lib/resource-key.js — the vocabulary of resource keys that is no module's alone. A Skill's content has no file of its
// own, so its resource key is namespaced rather than a path; every producer and reader of a skill's key goes through the
// helpers here, and so does the tier a resource is at until it is scored and the wording of the tiers a model scores at.
const SKILL_RESOURCE_PREFIX = 'skill:';

export const isSkillKey = resourceKey => resourceKey.startsWith(SKILL_RESOURCE_PREFIX);

// The resource key of the skill named `name`, and the name a skill key carries.
export const skillKeyOf = name => `${SKILL_RESOURCE_PREFIX}${name}`;
export const skillNameOf = resourceKey => resourceKey.slice(SKILL_RESOURCE_PREFIX.length);

// The Resource Score of a resource nobody has scored (`CONTEXT.md` Resource Score): a file is at A and a skill at N.
export const defaultTierOf = resourceKey => (isSkillKey(resourceKey) ? 'N' : 'A');

// The tiers a file and a skill may be given, as the lists a model scores from word them: the inner seal's summary call and the bucket score's checkpoint.
export const FILE_TIERS = '- a file: N none of it; R the lines this conversation read of it, clipped to a head and tail; S the symbols those lines fall in; A all of those lines.';
export const SKILL_TIERS = '- a skill: N none of it; A its text.';
