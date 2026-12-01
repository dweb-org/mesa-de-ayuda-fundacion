-- Visitor cases and three new categories (plan 2026-12-01, TASK-024).
--
-- Additive only. `alter type ... add value` cannot be used in the same
-- transaction as the new value, so this migration holds nothing else.
alter type public.sender_kind add value if not exists 'visitor';
alter type public.ticket_category add value if not exists 'sitio';
alter type public.ticket_category add value if not exists 'acceso';
alter type public.ticket_category add value if not exists 'sugerencia';
