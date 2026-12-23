// lib/format-age.js — the age of a handoff as a listing shows it: how long ago `createdAt` was, in the coarsest whole unit of minutes, hours or days. The ambiguity list of a load and the handoff catalog's rows state an age with it.
export function formatAge(createdAt) {
  const diffMs = Math.max(0, Date.now() - createdAt);
  const mins = Math.floor(diffMs / 60000);
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}
