import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { requireUser } from '@/lib/authGuard';
import { promises as dns } from 'dns';

export const runtime = 'nodejs';
export const maxDuration = 60;

// VERIFICACIÓN DE CORREOS (antes de aprobar):
//   1. ¿El dominio del correo recibe correo (registro MX)?   No -> 'a_pie'
//   2. ¿El correo aparece publicado en la web de la empresa?  Sí -> 'ok'
//   3. Dominio con MX pero el correo no aparece en la web      -> 'dudoso'
// En email_check_note se guardan los correos que sí publica la web (alternativas).
// Procesa una tanda pequeña por llamada (límite de 60 s de Vercel); el panel repite hasta terminar.

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi;
const JUNK_RE = /\.(png|jpe?g|gif|svg|webp|css|js)$|sentry|wixpress|example|ejemplo|@\d|domain\.com|email\.com|correo\.com|empresa\.com|tudominio|yourdomain/i;
const PAGES = ['', '/contacto', '/contactenos', '/contactanos', '/contact', '/es/contacto', '/en/contact', '/contacto-2', '/contact-us'];

async function fetchText(url: string, ms = 8000): Promise<string> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctrl.signal, redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ProcdiVerifier/1.0)' } });
    if (!r.ok) return '';
    const txt = await r.text();
    return txt.slice(0, 600000);
  } catch {
    return '';
  } finally {
    clearTimeout(t);
  }
}

async function hasMx(domain: string): Promise<boolean> {
  try {
    const mx = await dns.resolveMx(domain);
    return mx.some(r => r.exchange && r.exchange !== '.');
  } catch {
    return false;
  }
}

async function emailsOnWebsite(website: string): Promise<Set<string>> {
  const found = new Set<string>();
  if (!website) return found;
  let base = '';
  try {
    const u = new URL(website.startsWith('http') ? website : `https://${website}`);
    base = `${u.protocol}//${u.host}`;
  } catch {
    return found;
  }
  const htmls = await Promise.all(PAGES.map(p => fetchText(base + p)));
  for (const h of htmls) {
    const decoded = h.replace(/&#64;|\[at\]|\(at\)/gi, '@');
    for (const m of decoded.match(EMAIL_RE) || []) {
      const e = m.toLowerCase().replace(/\.$/, '');
      if (!JUNK_RE.test(e)) found.add(e);
    }
  }
  return found;
}

async function checkLead(lead: any) {
  const email = (lead.email || '').toString().trim().toLowerCase();
  const domain = email.split('@')[1] || '';
  if (!email || email.startsWith('no-email-') || !domain) {
    return { email_check: 'a_pie', email_check_note: 'Sin correo: contactar por web, LinkedIn o teléfono' };
  }
  const [mxOk, webEmails] = await Promise.all([hasMx(domain), emailsOnWebsite(lead.website || `https://${domain}`)]);
  const alternativas = Array.from(webEmails)
    .filter(e => e !== email)
    .sort((a, b) => Number(b.endsWith('@' + domain)) - Number(a.endsWith('@' + domain)))
    .slice(0, 5);
  const altTxt = alternativas.length ? `En la web: ${alternativas.join(', ')}` : 'La web no publica correos';
  if (!mxOk) {
    return { email_check: 'a_pie', email_check_note: `El dominio ${domain} no recibe correo. ${altTxt}` };
  }
  if (webEmails.has(email)) {
    return { email_check: 'ok', email_check_note: 'Correo publicado en la web' };
  }
  return { email_check: 'dudoso', email_check_note: `No aparece en la web. ${altTxt}` };
}

export async function POST(req: NextRequest) {
  try {
    const authError = await requireUser(req);
    if (authError) return authError;

    const { project_id, lead_ids, recheck } = await req.json().catch(() => ({}));
    if (!project_id) throw new Error('Falta project_id');

    const BATCH = 6;
    let query = supabaseAdmin
      .from('leads_campaign')
      .select('id,email,website,email_check')
      .eq('project_id', project_id)
      // Solo los que aún no se han enviado (no tiene sentido verificar los ya enviados).
      .in('status', ['NEW', 'lead_nuevo', 'DRAFT', 'APPROVED', 'PARKED', 'BOUNCED']);

    if (Array.isArray(lead_ids) && lead_ids.length > 0) {
      query = query.in('id', lead_ids.slice(0, BATCH));
    } else if (!recheck) {
      query = query.is('email_check', null);
    }

    const { data: leads, error } = await query.limit(BATCH);
    if (error) throw error;
    if (!leads || leads.length === 0) {
      return NextResponse.json({ success: true, processed: 0, results: [] });
    }

    const results = await Promise.all(leads.map(async (lead: any) => {
      const r = await checkLead(lead);
      await supabaseAdmin.from('leads_campaign').update(r).eq('id', lead.id);
      return { id: lead.id, ...r };
    }));

    return NextResponse.json({ success: true, processed: results.length, results });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
