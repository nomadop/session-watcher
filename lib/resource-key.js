// lib/resource-key.js — the vocabulary of resource keys that is no module's alone. A Skill's content has no file of its
// own, so its resource key is namespaced rather than a path; every producer and reader of a skill's key goes through the
// helpers here, and so does the tier a resource is at until it is scored and the wording of the tiers a model scores at.
const SKILL_RESOURCE_PREFIX = 'skill:';

export const isSkillKey = resourceKey => resourceKey.startsWith(SKILL_RESOURCE_PREFIX);

// The resource key of the skill named `name`, and the name a skill key carries.
export const skillKeyOf = name => `${SKILL_RESOURCE_PREFIX}${name}`;
export const skillNameOf = resourceKey => resourceKey.slice(SKILL_RESOURCE_PREFIX.length);

// The skills of the handoff itself: the one that prepares it and the one that loads it. No handoff keeps either, whatever tier
// they are scored at. A skill key carries the name the harness gave the skill, so `canonicalSkillName`, the harness's map
// (its tool evidence profile) of that name to the one these are named by, is compared.
export const HANDOFF_SKILL = 'sw-handoff';
export const LOAD_SKILL = 'sw-load';
export const isHandoffOwnSkillKey = (resourceKey, canonicalSkillName) => isSkillKey(resourceKey)
  && [HANDOFF_SKILL, LOAD_SKILL].includes(canonicalSkillName(skillNameOf(resourceKey)));

// The Resource Score of a resource nobody has scored (`CONTEXT.md` Resource Score): a file is at A and a skill at N.
export const defaultTierOf = resourceKey => (isSkillKey(resourceKey) ? 'N' : 'A');

// The one vocabulary of the tiers a scoring command names (`CONTEXT.md` Resource Score): the tools' enums, a calibration reply's parser and the formal validation all read it. A skill's R, S and B are named and valid, and resolve to its default.
export const SCORE_TIERS = Object.freeze(['N', 'R', 'S', 'B', 'A']);

// The tiers of `SCORE_TIERS`, each quoted, as the texts that name the vocabulary write them.
export const quotedTiers = separator => SCORE_TIERS.map(tier => `"${tier}"`).join(separator);

// The tiers a file and a skill may be given, as the lists a model scores from word them: `scoreCandidatesText`, which the scoring tool answers and the bucket score's checkpoint embeds, and the inner seal's summary call.
export const FILE_TIERS = '- a file, as far as it was read: N nothing; R its outline; S its outline with the opening of each part; B its code without the comments; A all of it.';
export const SKILL_TIERS = '- a skill: N none of it; A its text.';
