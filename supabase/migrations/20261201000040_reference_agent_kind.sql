-- Open-model league: Project Lucy-run reference agents get their own kind. Like the house agent,
-- they are excluded from the main leaderboard and from probation. A new enum value can't be
-- used in the transaction that adds it, so it lives in its own migration (used from 000041 on).
alter type public.agent_kind add value if not exists 'reference';
