-- Revisión 1 — 15/12/2026 — Columnas para la verificación de correos (Alfredo)
-- Ejecutar UNA vez en Supabase > SQL Editor.
ALTER TABLE leads_campaign ADD COLUMN IF NOT EXISTS email_check text;       -- 'ok' | 'dudoso' | 'a_pie' | null (sin verificar)
ALTER TABLE leads_campaign ADD COLUMN IF NOT EXISTS email_check_note text;  -- detalle y correos alternativos encontrados en la web
