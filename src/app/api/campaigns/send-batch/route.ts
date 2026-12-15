import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { GoogleGenAI } from '@google/genai';
import { Resend } from 'resend';
import { generateImportDiligenceHtml } from '@/lib/templates/import_diligence_campaign';
import { requireUser } from '@/lib/authGuard';
import { normalizeLeadLang } from '@/lib/langUtils';

// Configure this to true if deploying to Vercel and you want this to run longer
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  try {
    const authError = await requireUser(req);
    if (authError) return authError;

    const { project_id, selectedLeads } = await req.json().catch(() => ({ project_id: '', selectedLeads: [] }));
    
    const apiKey = process.env.GEMINI_API_KEY;
    const resendKey = process.env.RESEND_API_KEY;

    if (!apiKey || !resendKey) {
      return NextResponse.json({ error: 'Faltan claves de API (Gemini o Resend)' }, { status: 500 });
    }

    const ai = new GoogleGenAI({ apiKey });

    // Get pending leads
    let query = supabaseAdmin
      .from('leads_campaign')
      .select('*')
      .in('status', ['NEW', 'lead_nuevo']);

    // Solo leads del proyecto activo (antes tomaba los NEW de cualquier proyecto).
    if (project_id) {
      query = query.eq('project_id', project_id);
    }

    if (selectedLeads && selectedLeads.length > 0) {
      query = query.in('id', selectedLeads);
    }

    const { data: leads, error } = await query
      .order('created_at', { ascending: false })
      .limit(5); // Reduce batch size to prevent Vercel 10s/60s timeout

    if (error) throw error;
    if (!leads || leads.length === 0) {
      return NextResponse.json({ success: true, message: 'No hay leads nuevos para procesar.', sentCount: 0 });
    }

    // Fetch Project Context
    let campaignGoal = '';
    let attachmentUrl = '';
    let projectName = '';
    let projectLanguage = 'en';
    if (project_id) {
        const { data: project } = await supabaseAdmin.from('projects').select('*').eq('id', project_id).single();
        if (project) {
            campaignGoal = project.objective;
            attachmentUrl = project.attachment_url || '';
            projectName = project.name || '';
            projectLanguage = project.language || 'en';
        }
    }

    let sentCount = 0;
    const fallos: string[] = [];

    // Process in parallel to save time
    await Promise.all(leads.map(async (lead) => {
      // Idioma POR LEAD: si el lead trae idioma propio (columna Language S/E -> es/en),
      // manda ese; si no, cae al idioma del proyecto (comportamiento anterior).
      const languageCode = normalizeLeadLang(lead.language) || projectLanguage;
      // ¿El lead trae idioma propio explícito? Si es así, ese idioma MANDA en cualquier
      // proyecto (incluida la plantilla genérica), por encima de heurísticas de dominio/país.
      const hasLeadLang = !!normalizeLeadLang(lead.language);

      const languageMap: Record<string, { name: string; subject: string; body: string }> = {
        es: {
          name: 'ESPAÑOL',
          subject: "SURE: Oportunidad Estratégica",
          body: `Estimado ${lead.nombre_contacto || 'Equipo Directivo'},\n\nNos ponemos en contacto en relación a sus operaciones en el sector de ${lead.sector || 'comercio internacional'}.\n\nAtentamente,\nSURE Ecosystem`
        },
        en: {
          name: 'INGLÉS',
          subject: "SURE: Strategic Opportunity",
          body: `Dear ${lead.nombre_contacto || 'Management Team'},\n\nWe are writing to you in relation to your operations in the ${lead.sector || 'international trade'} sector.\n\nBest regards,\nSURE Ecosystem`
        },
        fr: {
          name: 'FRANCÉS',
          subject: "SURE: Opportunité Stratégique",
          body: `Cher ${lead.nombre_contacto || 'Équipe de Direction'},\n\nNous vous contactons concernant vos activités dans le secteur de ${lead.sector || 'commerce international'}.\n\nCordialement,\nSURE Ecosystem`
        },
        de: {
          name: 'ALEMÁN',
          subject: "SURE: Strategische Gelegenheit",
          body: `Sehr geehrte(r) ${lead.nombre_contacto || 'Geschäftsführung'},\n\nwir kontaktieren Sie bezüglich Ihrer Aktivitäten im Bereich ${lead.sector || 'internationaler Handel'}.\n\nMit freundlichen Grüßen,\nSURE Ecosystem`
        },
        pt: {
          name: 'PORTUGUÉS',
          subject: "SURE: Oportunidade Estratégica",
          body: `Prezado ${lead.nombre_contacto || 'Diretoria'},\n\nEntramos em contato em relação às suas operações no setor de ${lead.sector || 'comércio internacional'}.\n\nAtenciosamente,\nSURE Ecosystem`
        },
        zh: {
          name: 'CHINO',
          subject: "SURE: 战略合作机会",
          body: `尊敬的 ${lead.nombre_contacto || '管理团队'}：\n\n我们写信给您是关于您在 ${lead.sector || '国际贸易'} 领域的业务运营。\n\n此致，\nSURE Ecosystem`
        },
        ru: {
          name: 'RUSO',
          subject: "SURE: Стратегическая возможность",
          body: `Уважаемый ${lead.nombre_contacto || 'Руководитель'},\n\nМы обращаемся к вам по поводу вашей деятельности в секторе ${lead.sector || 'международная торговля'}.\n\nС уважением,\nSURE Ecosystem`
        },
        ar: {
          name: 'ÁRABE',
          subject: "SURE: فرصة استراتيجية",
          body: `عزيزي ${lead.nombre_contacto || 'فريق الإدارة'}،\n\nنكتب إليكم بخصوص عملياتكم في قطاع ${lead.sector || 'التجارة الدولية'}.\n\nمع أطيب التحيات,\nSURE Ecosystem`
        },
        hi: {
          name: 'HINDI',
          subject: "SURE: रणनीतिक अवसर",
          body: `प्रिय ${lead.nombre_contacto || 'प्रबंधन दल'},\n\nहम ${lead.sector || 'अंतरराष्ट्रीय व्यापार'} क्षेत्र में आपके संचालन के संबंध में आपसे संपर्क कर रहे हैं।\n\nसादर,\nSURE Ecosystem`
        },
        lt: {
          name: 'LITUANO',
          subject: "SURE: Strateginė galimybė",
          body: `Gerb. ${lead.nombre_contacto || 'Vadovybe'},\n\nKreipiamės į jus dėl jūsų veiklos ${lead.sector || 'tarptautinės prekybos'} sektoriuje.\n\nPagarbiai,\nSURE Ecosystem`
        }
      };

      const langInfo = languageMap[languageCode] || languageMap.en;
      const languageName = langInfo.name;

      // BID & PROPOSALS (servicio de licitaciones IPC de MB PROCDI). Se activa SOLO por el
      // NOMBRE del proyecto ("licitación/licitaciones" o "bid"), y tiene PRIORIDAD sobre todas
      // las demás ramas (la carta del Objetivo menciona kV, transformadores, etc. y podría
      // disparar otras ramas por campaignGoal). Lee la carta modelo del campo Objetivo y
      // respeta el idioma por-lead (S/E). Nombra el proyecto p. ej. "Licitaciones IPC México".
      // MODELO LITERAL: si el Objetivo del proyecto empieza con "MODELO OBLIGATORIO", la carta
      // del Objetivo se usa TAL CUAL (versión ES o EN según el idioma del lead), sin plantillas
      // fijas. Tiene prioridad sobre TODAS las ramas (también sobre la de RMA/diligencia,
      // que si no se dispararía por "RMA" en el nombre y usaría su HTML fijo).
      const isLiteralModel = /^\s*MODELO OBLIGATORIO/i.test(campaignGoal || '');

      const isBidProposals = !isLiteralModel && /licitaci|\bbid\b/i.test(projectName || '');

      const isMetersProject =
        !isBidProposals && (
        /medidor|meter|cnel|ecuador|ansi/i.test(projectName || '') ||
        /medidor|meter|cnel|ecuador|ansi/i.test(campaignGoal || ''));

      // Alianza de suministro de minerales (p. ej. estaño). Se activa por el NOMBRE del
      // proyecto (tokens específicos) para NO colisionar con el proyecto "Due Diligence
      // Commodities". Genera un drip corto y personal en inglés (ángulo: yo traigo compradores,
      // ellos suministran). Nombra el proyecto p. ej. "Estaño — Alianza de suministro".
      const isMineralSourcing =
        !isBidProposals && !isMetersProject &&
        /esta[ñn]o|\btin\b|alianza|abastecimiento|supply[\s-]?alliance|sourcing[\s-]?alliance|mineral supply/i.test(projectName || '');

      // RFQ de SCRAP: MB PROCDI compra por encargo de compradores y pide cotización a
      // vendedores de scrap. Se activa por el NOMBRE del proyecto ("scrap"/"chatarra").
      // Correo corto/personal, respeta el idioma por-lead (S/E). Nombra el proyecto p. ej.
      // "Scrap metálico — proveedores".
      // Rama de RFQ de commodities (originalmente "scrap"): lee la carta del campo Objetivo
      // del proyecto, respeta el idioma por-lead (S/E) y usa asuntos neutros de metales.
      // Se activa por palabras del NOMBRE del proyecto. Va después de minerales/medidores.
      const isScrapSourcing =
        !isBidProposals && !isMetersProject && !isMineralSourcing &&
        /scrap|chatarra|\brfq\b|proveedor|sourcing|cotiza|material|varios/i.test(projectName || '');

      const isLithuanian = languageCode === 'lt';
      const isImportDiligence = !isLiteralModel && !isBidProposals && !isLithuanian && !isMetersProject && !isScrapSourcing && (/import|mid-market|\brma\b|distribuidor/i.test(campaignGoal || '') || /import|mid-market|\brma\b|distribuidor/i.test(projectName || ''));
      const isDNSProject = /dns/i.test(projectName || '') || /dns/i.test(campaignGoal || '');
      const isProcdiProject = 
        isMetersProject ||
        /clinica|clínica|medical|kaun|vilniu|marija|procdi|odontolog|dant|lietuva/i.test(projectName || '') ||
        /clinica|clínica|medical|kaun|vilniu|marija|procdi|odontolog|dant|lietuva|antonio@procdi\.com/i.test(campaignGoal || '');
      
      const cleanEmpresaName = (lead.empresa || '').replace(/\.(com|co|net|org|io|ai|biz|info|us|uk|br|cn|in|de|fr|es|it|jp|ru|au)(\.[a-z]{2})?$/i, '').trim().toUpperCase() || 'TEAM';

      let subject = langInfo.subject;
      let body = langInfo.body;

      let emailContentText = body; 
      let htmlBody: string | undefined = undefined;

      try {
         let promptText = "";
         if (isLiteralModel) {
            const isEs = languageCode === 'es';
            const rawContacto = (lead.nombre_contacto || '').toString().trim();
            const contactoEsCargo = /\b(gerente|gerencia|director|directora|contacto|equipo|departamento|responsable|compras|investor|relation|manager|team|sales|purchasing)\b/i.test(rawContacto)
               || rawContacto.toLowerCase() === (lead.empresa || '').toString().trim().toLowerCase();
            const contactForGreeting = (!rawContacto || rawContacto.length <= 4 || contactoEsCargo) ? 'VACÍO' : rawContacto;
            const litSignature = isEs
               ? 'Antonio Baronas\nMB PROCDI · Kaunas, Lituania\n+370 689 41110 · antonio@procdi.com'
               : 'Antonio Baronas\nMB PROCDI · Kaunas, Lithuania\n+370 689 41110 · antonio@procdi.com';
            promptText = `
            Vas a preparar una secuencia de 3 correos a partir de un MODELO que el usuario ya aprobó. NO eres redactor: eres copista. Tu trabajo es copiar, no mejorar.

            MODELO Y CONDICIONES DEL USUARIO:
            """
            ${campaignGoal.trim()}
            """

            IDIOMA DE ESTE PROSPECTO: ${isEs ? 'ESPAÑOL → usa la versión ES del modelo (asunto y cuerpo).' : 'INGLÉS → usa la versión EN del modelo (subject y cuerpo).'}

            REGLAS OBLIGATORIAS PARA EL CORREO 1:
            - Asunto: copia EXACTAMENTE el asunto de la versión ${isEs ? 'ES' : 'EN'}, sin cambiar ni una palabra.
            - Cuerpo: copia EXACTAMENTE el texto de la versión ${isEs ? 'ES' : 'EN'}, palabra por palabra, mismos párrafos y mismo orden. Prohibido añadir, quitar, resumir, reordenar o "mejorar" frases. Prohibido añadir cifras, porcentajes, plazos o beneficios que no estén en el modelo.
            - Lo ÚNICO que cambias es el saludo: si el contacto NO es 'VACÍO', usa '${isEs ? `Estimado ${contactForGreeting}:` : `Dear ${contactForGreeting},`}'${isEs ? ' (usa "Estimada" si el nombre es claramente de mujer)' : ''}. Si es 'VACÍO', usa '${isEs ? 'Estimados señores:' : 'Dear Sir or Madam,'}'.

            CORREOS 2 Y 3: sigue las condiciones del usuario para el correo 2 y el correo 3 (longitud máxima incluida), en el mismo idioma. Asunto del correo 2: "Re: " + asunto del correo 1. Asunto del correo 3: el mismo asunto del correo 1 precedido de "${isEs ? 'Último mensaje: ' : 'Last note: '}".

            PARA LOS 3 CORREOS:
            - Doble salto de línea ('\\n\\n') entre párrafos. Sin enlaces, sin listas, sin marcadores [ ] o { }.
            - Cierra cada correo con '${isEs ? 'Saludos cordiales,' : 'Kind regards,'}' y debajo, en líneas separadas, esta firma exacta:
            ${litSignature}

            Devuelve ÚNICAMENTE un objeto JSON válido, sin markdown:
            {
               "email_1_subject": "...",
               "email_1_content": "...",
               "email_2_subject": "...",
               "email_2_content": "...",
               "email_3_subject": "...",
               "email_3_content": "..."
            }
            `;
         } else if (isBidProposals) {
            // BID & PROPOSALS: secuencia de 3 correos a empresas IPC (o fabricantes) ofreciendo
            // la preparación de paquetes técnicos en inglés. La carta sale del Objetivo del proyecto.
            const isEs = languageCode === 'es';
            const empresaNice = (lead.empresa || '').replace(/\.(com|co|net|org|io|ai|biz|info|us|uk|br|cn|in|de|fr|es|it|jp|ru|au|mx)(\.[a-z]{2})?$/i, '').trim() || (isEs ? 'su empresa' : 'your company');
            // Si el campo de contacto trae un CARGO ("Gerente de Licitaciones", "Contacto de Ofertas"...)
            // o repite el nombre de la empresa, no es una persona: se saluda al equipo.
            const rawContacto = (lead.nombre_contacto || '').toString().trim();
            const contactoEsCargo = /\b(gerente|gerencia|director|directora|direcci[oó]n|contacto|equipo|departamento|[aá]rea|jefe|jefa|coordinador|responsable|licitaciones|propuestas|ofertas|compras|procura)\b/i.test(rawContacto)
               || rawContacto.toLowerCase() === (lead.empresa || '').toString().trim().toLowerCase();
            const contactForGreeting = (!rawContacto || rawContacto.length <= 4 || contactoEsCargo || /^(ltd|inc|co|llc)/i.test(rawContacto.replace(/[^a-zA-Z]/g, ''))) ? 'VACÍO' : rawContacto;
            const cargo = (lead.cargo || lead.nota_contacto || '').toString().trim() || 'VACÍO';
            const proyectoReciente = (lead.comentario || '').toString().trim().slice(0, 400) || 'VACÍO';
            // País del proyecto: se toma del NOMBRE ("Licitaciones IPC Panamá" -> "Panamá"),
            // o del país del lead. Así cada país (México, Nicaragua, Panamá...) tiene su
            // propio proyecto y su propia carta en el Objetivo, sin interferir entre sí.
            const paisProyecto = (projectName || '')
               .replace(/licitaci[oó]n(es)?|\bbid\b|&|proposals?|\bipc\b|\bepc\b|fabricantes?|[—–\-:|]/gi, ' ')
               .replace(/\s+/g, ' ').trim();
            const pais = (lead.pais || '').toString().trim() || paisProyecto || 'VACÍO';
            const bidSignature ="Antonio Baronas — Ingeniero Electricista · MB PROCDI · Kaunas, Lituania · +370 689 41110 (WhatsApp) · antonio@procdi.com";
            const bidSignatureEn = "Antonio Baronas — Electrical Engineer · MB PROCDI · Kaunas, Lithuania · +370 689 41110 (WhatsApp) · antonio@procdi.com";
            // Carta base de respaldo (si el Objetivo del proyecto viene vacío).
            const bidModel = (campaignGoal && campaignGoal.trim().length > 20)
               ? campaignGoal.trim()
               : `CORREO 1 — Asunto: El tiempo mata más licitaciones que el precio
Soy Antonio Baronas, ingeniero electricista. Llevo más de 20 años preparando licitaciones de subestaciones y líneas de transmisión para empresas IPC y fabricantes en unos 30 países. Cada día que tarda la especificación en llegar en inglés al fabricante es un día menos para que cotice. Separamos las bases de licitación por producto o servicio y entregamos cada paquete técnico en inglés (especificación, lista de materiales y formulario de experiencia del fabricante) en 1 a 3 días, y nunca en más de una semana, con glosario IEC de más de 550 términos y revisión de un ingeniero de la especialidad (eléctrica, civil o mecánica). Les propongo una prueba sin costo con un paquete real de su próxima licitación. ¿Tienen alguna en preparación? Si les resulta útil, con gusto les envío una presentación breve del servicio. Si no es usted la persona indicada, le agradeceré hacer llegar este mensaje al área de Licitaciones o Comercial.
CORREO 2 — Asunto: "The Wii Remote should contain circuit monitoring relays" — ejemplo real de traducción automática de "mando sincronizado" (correcto: controlled switching device); no somos traductores, somos ingenieros; la prueba sin costo sigue disponible.
CORREO 3 — Asunto: Licitaciones con fabricantes extranjeros — último mensaje; caso Las Brechas 500/230 kV: 69 + 15 páginas en unos 15 minutos de proceso más revisión técnica; envíennos las bases y en 24 horas les devolvemos propuesta de paquetes, plazo y precio.`;
            promptText = `
            Eres Antonio Baronas, ingeniero electricista, de MB PROCDI (Kaunas, Lituania). Ofreces un servicio de Bid & Proposals: preparas los paquetes técnicos de licitaciones (especificación en inglés técnico, lista de materiales y formulario de experiencia del fabricante) para que los fabricantes coticen a tiempo.

            Redacta una SECUENCIA DE 3 CORREOS EN ${isEs ? `ESPAÑOL formal${pais !== 'VACÍO' ? ` (con el vocabulario técnico y comercial habitual en ${pais})` : ''}` : 'INGLÉS (formal, británico)'} siguiendo esta CARTA MODELO Y CONDICIONES del usuario:
            """
            ${bidModel}
            """

            REGLAS OBLIGATORIAS:
            - Sigue la CARTA MODELO lo más fielmente posible: mismos argumentos, mismas cifras, mismo orden. NO inventes cifras, clientes, proyectos, precios, descuentos ni plazos que no estén en el modelo.
            - ${isEs
                ? (/IPC \(EPC\)/.test(bidModel)
                    ? 'Escribe en español. Usa "IPC (EPC)" EXACTAMENTE donde lo usa la carta modelo (no quites "(EPC)") y "IPC" en el resto. Trato en plural (ustedes / nosotros).'
                    : 'Escribe en español. Usa SIEMPRE "IPC" (nunca "EPC"). Trato en plural (ustedes / nosotros).')
                : 'Traduce el modelo al inglés técnico. En inglés usa "EPC" (nunca "IPC"), "tender documents" por "bases de licitación" o "pliego" y "manufacturer experience form". El ejemplo "The Wii Remote..." se mantiene tal cual, explicando que es la traducción automática de un término en español.'}
            - Asuntos: usa EXACTAMENTE los asuntos indicados en la carta modelo para cada correo${isEs ? '' : ' (traducidos al inglés, salvo la cita "The Wii Remote should contain circuit monitoring relays", que va igual)'}. NO uses "Re:" salvo que el modelo lo indique.
            - Saludo: si el contacto NO es 'VACÍO', usa '${isEs ? `Estimado ${contactForGreeting}:` : `Dear ${contactForGreeting},`}'${isEs ? ' (usa "Estimada" si el nombre es de mujer; corrige tildes evidentes del nombre, p. ej. Alvaro → Álvaro, Gonzalez → González; conserva "Ing." o "Lic." si vienen en el nombre)' : ''}. Si es 'VACÍO', usa '${isEs ? `Estimado equipo de ${empresaNice}:` : `Dear ${empresaNice} team,`}'.
            - Personalización: si "Proyecto reciente" NO es 'VACÍO', puedes añadir en el correo 1 UNA frase breve que lo mencione (sin inventar datos que no estén ahí), redactada con prudencia (p. ej. "Entiendo que en [empresa] desarrollan…"; NUNCA "Sé que…"). Al nombrar la empresa usa su nombre corto, sin razón social ni siglas societarias (S.A.S., S.A., Ltda., S.A. de C.V., C.A.). Si es 'VACÍO', no personalices con proyectos.
            - Longitud: NO resumas ni acortes la carta modelo. Reproduce cada correo casi literalmente (mismas frases, incluidas las de cierre como la oferta de presentación y la petición de reenvío), cambiando solo lo imprescindible para el saludo. Límite orientativo: correo 1 hasta 220 palabras; correos 2 y 3 hasta 150 palabras.
            - NADA de marcadores tipo [ ] o { }. Texto 100% limpio y humano. Doble salto de línea ('\\n\\n') entre párrafos. Sin enlaces ni adjuntos.
            - PROHIBIDO poner extensiones de dominio (.com, .mx, etc.) al nombrar la empresa.
            - Cierra CADA uno de los 3 correos con '${isEs ? 'Saludos cordiales,' : 'Kind regards,'}' y debajo esta firma de solo texto: "${isEs ? bidSignature : bidSignatureEn}".

            Información del Prospecto:
            - Empresa: ${empresaNice}
            - Contacto: ${contactForGreeting}
            - Cargo: ${cargo}
            - País: ${pais}
            - Proyecto reciente: ${proyectoReciente}

            Devuelve ÚNICAMENTE un objeto JSON válido, sin markdown, sin texto adicional.

            Estructura JSON estricta requerida:
            {
               "email_1_subject": "[Asunto del correo 1 según el modelo]",
               "email_1_content": "[Correo 1 completo, con saludo y firma]",
               "email_2_subject": "[Asunto del correo 2 según el modelo]",
               "email_2_content": "[Correo 2 completo, con saludo y firma]",
               "email_3_subject": "[Asunto del correo 3 según el modelo]",
               "email_3_content": "[Correo 3 completo, con saludo y firma]"
            }
            `;
         } else if (isMetersProject) {
            const metersTemplate = `Dear [Contact Person],
I hope this email finds you well.

Our company is currently managing the technical integration and sourcing package for a bidding consortium preparing a turnkey proposal for a major smart grid expansion project for a leading utility in South America, encompassing the supply of approx. 12,000 advanced ANSI smart electricity meters with integrated 4G LTE telemetry.

We are conducting a preliminary sourcing process to select a reliable technology partner/manufacturer to supply the meters and provide technical backing for our bid. We are looking to establish an exclusive partnership for this specific opportunity with a manufacturer that can comply with the following critical requirements:

1. ANSI Standard Portfolio: Full compliance with ANSI C12.1, C12.10, C12.18, and C12.19. We require Form 2S (with disconnect), Form 3S, Form 4S, Form 9S, Form 12S (with disconnect), and Form 16S.
2. Telecommunications: Integrated 4G LTE communication module supporting bands compatible with South American carriers (including B2, B4, B8, and B28) concurrently, with fallback to 3G/2G. Fully internal antenna with gain >= +3 dBi and efficiency > 60%.
3. Interoperability: Willingness to support and certify compatibility with major HES platforms (including Trilliant and Honeywell NetSense).
4. Physical Design: 3.6 V Lithium battery for RTC, which must be fully accessible and replaceable from an external socket/compartment without breaking the main metrological enclosure seals.
5. Commercial & Logistics: 60-month factory warranty and standard industrial palletization.

Please note that to protect our bidding consortium's position, the exact name of the utility, country coordinates, and detailed bill of quantities will only be disclosed under a mutual Non-Disclosure and Non-Circumvention Agreement (NDA/NCND).

Please let us know if your company has ANSI C12 certified models that meet these requirements and if you are interested in discussing an exclusive partnership and price quotation under NDA.

We look forward to your prompt response.

Best regards,

Antonio Baronas
Sourcing Integration Team | PROCDI
Ph: +37068941110
e-mail: antonio@procdi.com

Company code: 307515454
Partizanų g. 61-806, LT-49282
Kaunas, Lithuania`;

            promptText = `
            Eres un experto redactor de correos B2B corporativos (Cold Emails). Tu tarea es adaptar la siguiente plantilla del proyecto de Medidores Inteligentes ANSI para este prospecto específico.
            
            PLANTILLA A ADAPTAR:
            """
            ${metersTemplate}
            """
            
            Información del Prospecto:
            - Empresa: ${cleanEmpresaName}
            - Contacto (Nombre completo): ${(!lead.nombre_contacto || lead.nombre_contacto.length <= 4 || /^(ltd|inc|co|llc)/i.test(lead.nombre_contacto.replace(/[^a-zA-Z]/g, ''))) ? 'VACÍO' : lead.nombre_contacto}
            - Rol o Cargo en LinkedIn: ${lead.nota_contacto || 'VACÍO'}
            - Sector o Productos: ${lead.sector || 'Smart Meters'}
            
            REGLAS DE ADAPTACIÓN:
            1. Saludo inicial:
               - Si el Contacto no es 'VACÍO', usa un saludo formal en inglés usando su apellido (ej: 'Dear Mr. Liu,' o 'Dear Allen Liu,').
               - Si el Contacto es 'VACÍO', usa el cargo/rol del prospecto (ej: 'Dear LATAM Sales Manager,' o 'Dear Sales Manager,') si es coherente. Si no, usa 'Dear Sales Team at ${cleanEmpresaName},'.
               - NUNCA dejes corchetes o marcadores como '[Contact Person]' o '[Nombre del Contacto C-Level / LATAM Sales Manager]'. El saludo final resultante debe ser 100% limpio y de apariencia humana.
            2. Cuerpo del correo: Manten las especificaciones técnicas (las 5 especificaciones completas: ANSI standard, 4G LTE, HES interoperability, external battery compartment, 60-month warranty) y el texto exactamente igual que en la plantilla. No inventes otros requisitos ni borres estos.
            3. Asunto: Crea un asunto profesional en inglés que no sea genérico y capte el interés (ej: "Sourcing of ANSI Smart Meters - exclusive partnership for South American utility bid").
            4. Genera también el correo 2 (seguimiento corto en inglés de 2-3 líneas) y el correo 3 (cierre respetuoso de 2-3 líneas en inglés).
            
            Devuelve ÚNICAMENTE un objeto JSON válido, sin formato markdown (\`\`\`), sin texto adicional.
            
            Estructura JSON estricta requerida:
            {
               "email_1_subject": "Sourcing of ANSI Smart Meters - Partnership with [Empresa limpia]",
               "email_1_content": "[Cuerpo adaptado del correo 1, incluyendo la firma completa de Antonio Baronas al final exactamente como en la plantilla]",
               "email_2_subject": "Re: Sourcing of ANSI Smart Meters - Partnership with [Empresa limpia]",
               "email_2_content": "[Cuerpo del correo 2 en inglés, preguntando brevemente si pudieron revisar la propuesta de los 12,000 medidores ANSI]",
               "email_3_subject": "Closing project sourcing: Sourcing of ANSI Smart Meters",
               "email_3_content": "[Cuerpo del correo 3 en inglés de despedida, indicando amablemente que cerramos el expediente por falta de contacto]"
            }
            `;
         } else if (isMineralSourcing) {
            // Ángulo ALIANZA DE SUMINISTRO (minerales/estaño). Correos cortos, personales,
            // en inglés, sin adjuntos ni comisiones/NDA en el primer toque (lecciones de entregabilidad).
            // Nombre en formato NORMAL (no MAYÚSCULAS) para los asuntos: se ve más humano y
            // evita el efecto "grito" que penalizan algunos filtros. Quita solo el dominio.
            const empresaNice = (lead.empresa || '').replace(/\.(com|co|net|org|io|ai|biz|info|us|uk|br|cn|in|de|fr|es|it|jp|ru|au)(\.[a-z]{2})?$/i, '').trim() || 'your company';
            // Idioma por lead: 'es' -> secuencia en español; cualquier otro -> inglés (por
            // defecto/entregabilidad). El idioma sale de languageCode (lead.language o proyecto).
            const isEs = languageCode === 'es';
            const tinSubjects = isEs ? [
               `Alianza de suministro de estaño — ${empresaNice}`,
               `Compradores buscando estaño — ¿abiertos a una alianza?`,
               `Explorando una alianza de suministro — ${empresaNice}`
            ] : [
               `Tin supply partnership — ${empresaNice}`,
               `Buyers sourcing tin — open to a partnership?`,
               `Exploring a supply alliance — ${empresaNice}`
            ];
            const tinPick = tinSubjects[Math.floor(Math.random() * tinSubjects.length)];
            const tinClose = isEs ? `Cerrando el tema — ${empresaNice}` : `Closing the loop — ${empresaNice}`;
            const contactForGreeting = (!lead.nombre_contacto || lead.nombre_contacto.length <= 4 || /^(ltd|inc|co|llc)/i.test((lead.nombre_contacto || '').replace(/[^a-zA-Z]/g, ''))) ? 'VACÍO' : lead.nombre_contacto;
            promptText = isEs ? `
            Eres Antonio Baronas, de MB PROCDI (Kaunas, Lituania). Haces sourcing de commodities: aportas COMPRADORES y buscas PRODUCTORES/REFINADORES para suministrarles. Escribes a un productor para proponer una ALIANZA DE SUMINISTRO (tú traes la demanda; ellos, el material).

            Redacta una SECUENCIA DE 3 CORREOS EN ESPAÑOL (cold outreach), breve y personal. REGLAS OBLIGATORIAS:
            - CORTO. Primer correo: máximo 5-6 líneas. Sin párrafos largos. Sin logos ni adjuntos.
            - NADA de marcadores tipo [ ]. Texto 100% limpio y humano.
            - Saludo: si el contacto NO es 'VACÍO', usa 'Hola ${contactForGreeting},'. Si es 'VACÍO', usa 'Hola equipo de ${empresaNice},'.
            - El primer correo SOLO busca un "sí, cuéntame más": quién eres (1 línea), el gancho (trabajas con compradores que buscan activamente su producto y quieres explorar una alianza de suministro), y UNA pregunta simple (¿están abiertos y pueden suministrar?).
            - PROHIBIDO en el primer correo: comisiones, NDA/NCND, o pedir fichas técnicas/certificados/pagos. Di que compartirás detalles (volúmenes y especificaciones) SI hay interés.
            - Firma de solo texto, sin logo: "Antonio Baronas — MB PROCDI · Kaunas, Lithuania · +37068941110 · antonio@procdi.com".
            - Doble salto de línea ('\\n\\n') entre párrafos. PROHIBIDO poner extensiones de dominio (.com, .cn, etc.) al nombrar la empresa.

            Información del Prospecto:
            - Empresa: ${empresaNice}
            - Contacto: ${contactForGreeting}
            - Producto/Sector: ${lead.sector || lead.nota_empresa || 'metales / minerales'}

            Devuelve ÚNICAMENTE un objeto JSON válido, sin markdown, sin texto adicional.

            Estructura JSON estricta requerida:
            {
               "email_1_subject": "${tinPick}",
               "email_1_content": "[Correo 1 en español, breve y personal, según las reglas.]",
               "email_2_subject": "Re: ${tinPick}",
               "email_2_content": "[Seguimiento corto de 2-3 líneas en español, preguntando amablemente si pudieron verlo.]",
               "email_3_subject": "${tinClose}",
               "email_3_content": "[Cierre respetuoso de 2-3 líneas en español; asumes que quizá no es el momento y quedas disponible.]"
            }
            ` : `
            Eres Antonio Baronas, de MB PROCDI (Kaunas, Lituania). Haces sourcing de commodities: aportas COMPRADORES y buscas PRODUCTORES/REFINADORES para suministrarles. Escribes a un productor para proponer una ALIANZA DE SUMINISTRO (tú traes la demanda; ellos, el material).

            Redacta una SECUENCIA DE 3 CORREOS EN INGLÉS (cold outreach), breve y personal. REGLAS OBLIGATORIAS:
            - CORTO. Primer correo: máximo 5-6 líneas. Sin párrafos largos. Sin logos ni adjuntos.
            - NADA de marcadores tipo [ ]. Texto 100% limpio y humano.
            - Saludo: si el contacto NO es 'VACÍO', usa 'Hello ${contactForGreeting},'. Si es 'VACÍO', usa 'Hello ${empresaNice} team,'.
            - El primer correo SOLO busca un "sí, cuéntame más": quién eres (1 línea), el gancho (trabajas con compradores que buscan activamente su producto y quieres explorar una alianza de suministro), y UNA pregunta simple (¿están abiertos y pueden suministrar?).
            - PROHIBIDO en el primer correo: comisiones, NDA/NCND, o pedir datasheets/certificados/pagos. Di que compartirás detalles (volúmenes y especificaciones) SI hay interés.
            - Firma de solo texto, sin logo: "Antonio Baronas — MB PROCDI · Kaunas, Lithuania · +37068941110 · antonio@procdi.com".
            - Doble salto de línea ('\\n\\n') entre párrafos. PROHIBIDO poner extensiones de dominio (.com, .cn, etc.) al nombrar la empresa.

            Información del Prospecto:
            - Empresa: ${empresaNice}
            - Contacto: ${contactForGreeting}
            - Producto/Sector: ${lead.sector || lead.nota_empresa || 'metals / minerals'}

            Devuelve ÚNICAMENTE un objeto JSON válido, sin markdown, sin texto adicional.

            Estructura JSON estricta requerida:
            {
               "email_1_subject": "${tinPick}",
               "email_1_content": "[Correo 1 en inglés, breve y personal, según las reglas.]",
               "email_2_subject": "Re: ${tinPick}",
               "email_2_content": "[Seguimiento corto de 2-3 líneas en inglés, preguntando amablemente si pudieron verlo.]",
               "email_3_subject": "${tinClose}",
               "email_3_content": "[Cierre respetuoso de 2-3 líneas en inglés; asumes que quizá no es el momento y quedas disponible.]"
            }
            `;
         } else if (isScrapSourcing) {
            // RFQ de SCRAP: compra por encargo de compradores; pide cotización a vendedores.
            // Correo corto/personal, sin NDA/comisión/adjuntos en el primer toque. Respeta S/E.
            const isEs = languageCode === 'es';
            const empresaNice = (lead.empresa || '').replace(/\.(com|co|net|org|io|ai|biz|info|us|uk|br|cn|in|de|fr|es|it|jp|ru|au)(\.[a-z]{2})?$/i, '').trim() || (isEs ? 'su empresa' : 'your company');
            const scrapSubjects = isEs ? [
               `Suministro de metales — ${empresaNice}`,
               `Buscamos proveedores de metales — ¿cotizan?`,
               `Solicitud de cotización — metales`
            ] : [
               `Metal supply — ${empresaNice}`,
               `Sourcing metals — are you supplying?`,
               `Quotation request — metals`
            ];
            const scrapPick = scrapSubjects[Math.floor(Math.random() * scrapSubjects.length)];
            const scrapClose = isEs ? `Cerrando el tema — ${empresaNice}` : `Closing the loop — ${empresaNice}`;
            const contactForGreeting = (!lead.nombre_contacto || lead.nombre_contacto.length <= 4 || /^(ltd|inc|co|llc)/i.test((lead.nombre_contacto || '').replace(/[^a-zA-Z]/g, ''))) ? 'VACÍO' : lead.nombre_contacto;
            // La CARTA MODELO sale del proyecto (campo "Modelo / Condiciones Estrictas del Correo").
            // Si el proyecto no trae texto, usa una carta base en español (se traduce si el lead es E).
            const scrapModel = (campaignGoal && campaignGoal.trim().length > 20)
               ? campaignGoal.trim()
               : `Hola [saludo],
Soy Antonio Baronas, de MB PROCDI (Kaunas, Lituania). Trabajamos por encargo de compradores activos y, en este momento, buscamos proveedores fiables de los siguientes metales, en cualquiera de sus formas — chatarra/scrap, mineral (ore) o concentrado:
Aluminio · Cobalto · Cobre · Molibdeno · Níquel · Estaño · Vanadio · Zinc
Si su empresa dispone de alguno de ellos, nos gustaría explorar una relación de suministro y solicitarles una cotización. ¿Podrían indicarnos qué metales pueden suministrar y en qué forma (scrap, ore o concentrado), en qué volumen por cada uno, y si estarían abiertos a cotizar? Con esa información, coordinaremos con los compradores y les haremos llegar los detalles concretos de cada caso.`;
            promptText = isEs ? `
            Eres Antonio Baronas, de MB PROCDI (Kaunas, Lituania). Trabajas por encargo de COMPRADORES activos y buscas PROVEEDORES/VENDEDORES de scrap para pedirles cotización.

            Redacta una SECUENCIA DE 3 CORREOS EN ESPAÑOL (cold outreach), breve y personal, adaptando y personalizando esta CARTA MODELO al prospecto:
            """
            ${scrapModel}
            """
            REGLAS OBLIGATORIAS:
            - Respeta EXACTAMENTE los materiales y las preguntas de la CARTA MODELO (no añadas ni quites ninguno). NO inventes precios, NDA, comisiones ni adjuntos.
            - Saludo: si el contacto NO es 'VACÍO', usa 'Hola ${contactForGreeting},'. Si es 'VACÍO', usa 'Hola equipo de ${empresaNice},'.
            - NADA de marcadores tipo [ ]. Texto 100% limpio y humano. Doble salto de línea ('\\n\\n') entre párrafos.
            - Los 8 materiales en UNA sola línea separados por ' · '. PROHIBIDO poner extensiones de dominio (.com, etc.) al nombrar la empresa.
            - Firma de solo texto, sin logo: "Antonio Baronas — MB PROCDI · Kaunas, Lithuania · +37068941110 · antonio@procdi.com".
            - Correo 2: seguimiento corto (2-3 líneas). Correo 3: cierre respetuoso (2-3 líneas).

            Información del Prospecto:
            - Empresa: ${empresaNice}
            - Contacto: ${contactForGreeting}
            - Producto/Sector: ${lead.sector || lead.nota_empresa || 'scrap de metales'}

            Devuelve ÚNICAMENTE un objeto JSON válido, sin markdown, sin texto adicional.

            Estructura JSON estricta requerida:
            {
               "email_1_subject": "${scrapPick}",
               "email_1_content": "[Correo 1 en español: la carta modelo adaptada y personalizada, con la firma al final, según las reglas.]",
               "email_2_subject": "Re: ${scrapPick}",
               "email_2_content": "[Seguimiento corto de 2-3 líneas en español, preguntando amablemente si pudieron verlo.]",
               "email_3_subject": "${scrapClose}",
               "email_3_content": "[Cierre respetuoso de 2-3 líneas en español; asumes que quizá no es el momento y quedas disponible.]"
            }
            ` : `
            Eres Antonio Baronas, de MB PROCDI (Kaunas, Lituania). Trabajas por encargo de COMPRADORES activos y buscas PROVEEDORES/VENDEDORES de scrap para pedirles cotización. El correo va en INGLÉS; estas instrucciones son para ti.

            Redacta una SECUENCIA DE 3 CORREOS EN INGLÉS (cold outreach), breve y personal, adaptando y personalizando esta CARTA MODELO al prospecto:
            """
            ${scrapModel}
            """
            REGLAS OBLIGATORIAS:
            - Respeta EXACTAMENTE los materiales y las preguntas de la CARTA MODELO (no añadas ni quites ninguno). NO inventes precios, NDA, comisiones ni adjuntos.
            - Saludo: si el contacto NO es 'VACÍO', usa 'Hello ${contactForGreeting},'. Si es 'VACÍO', usa 'Hello ${empresaNice} team,'.
            - NADA de marcadores tipo [ ]. Texto 100% limpio y humano. Doble salto de línea ('\\n\\n') entre párrafos.
            - Los 8 materiales en UNA sola línea separados por ' · '. PROHIBIDO poner extensiones de dominio al nombrar la empresa.
            - Firma de solo texto, sin logo: "Antonio Baronas — MB PROCDI · Kaunas, Lithuania · +37068941110 · antonio@procdi.com".
            - Correo 2: seguimiento corto (2-3 líneas). Correo 3: cierre respetuoso (2-3 líneas).

            Información del Prospecto:
            - Empresa: ${empresaNice}
            - Contacto: ${contactForGreeting}
            - Producto/Sector: ${lead.sector || lead.nota_empresa || 'metal scrap'}

            Devuelve ÚNICAMENTE un objeto JSON válido, sin markdown, sin texto adicional.

            Estructura JSON estricta requerida:
            {
               "email_1_subject": "${scrapPick}",
               "email_1_content": "[Email 1 in English: the model letter adapted and personalized, with the signature at the end, per the rules.]",
               "email_2_subject": "Re: ${scrapPick}",
               "email_2_content": "[Short 2-3 line follow-up in English, politely asking if they saw it.]",
               "email_3_subject": "${scrapClose}",
               "email_3_content": "[Respectful 2-3 line close in English; you assume the timing may be off and remain available.]"
            }
            `;
         } else if (isImportDiligence) {
            // Rotación de asuntos (A/B): cada lead recibe uno de estos al azar.
            const esOptions = [
               `¿Quién verifica a sus proveedores antes de firmar?`,
               `Verificar a un proveedor en 7 minutos`,
               `Cuando llegan muchas ofertas, ¿quién las revisa?`,
               `${cleanEmpresaName}: el punto ciego al comprar a granel`
            ];
            const esPick = esOptions[Math.floor(Math.random() * esOptions.length)];
            const enOptions = [
               `Due diligence in 7 minutes? Yes, really`,
               `Due diligence in 7 minutes — see it yourself`,
               `Due diligence in 7 minutes? Here's the catch`
            ];
            const enPick = enOptions[Math.floor(Math.random() * enOptions.length)];
            const dilSubjects: Record<string, { s1: string; s2: string; s3: string }> = {
               en: { s1: enPick, s2: `Re: ${enPick}`, s3: `Closing forensic review: ${cleanEmpresaName}` },
               es: { s1: esPick, s2: `Re: ${esPick}`, s3: `Cerrando revisión forense: ${cleanEmpresaName}` },
               pt: { s1: `SURE: Proteção Forense de Capital - ${cleanEmpresaName}`, s2: `Re: SURE: Proteção Forense de Capital`, s3: `Encerrando revisão forense: ${cleanEmpresaName}` }
            };
            const dilSub = dilSubjects[languageCode] || dilSubjects.en;
            promptText = `
            Eres el Director de Riesgo Forense. Estamos automatizando nuestro acercamiento a la empresa ${cleanEmpresaName}.
            Ellos son importadores o distribuidores del sector ${lead.sector}.
            
            Tu única tarea es redactar UNA oración rompehielo (ice-breaker) extremadamente elegante y personalizada para el prospecto.
            El rompehielo debe reconocer su prestigio en su sector y el hecho de que como importadores internacionales manejan volúmenes críticos que merecen ser protegidos.
            
            Información del Prospecto:
            - Empresa: ${cleanEmpresaName}
            - Contacto: ${lead.nombre_contacto || 'Equipo Directivo'}
            - Rol: ${lead.nota_contacto || 'Directivo'}
            - Sector o Productos: ${lead.sector || lead.nota_empresa || 'importación de bienes internacionales'}
            
            REGLA ESTRICTA DE IDIOMA: DEBES redactar el rompehielo y traducir el sector EXCLUSIVAMENTE en ${languageName}.
            
            Devuelve ÚNICAMENTE un objeto JSON válido, sin formato markdown (\`\`\`).
            
            Estructura JSON estricta requerida:
            {
               "email_1_subject": "${dilSub.s1}",
               "email_1_content": "UNA SOLA ORACIÓN (el ice-breaker en ${languageName}).",
               "translated_sector": "Traduce de forma muy breve (2-4 palabras) el sector '${lead.sector}' al ${languageName}.",
               "email_2_subject": "${dilSub.s2}",
               "email_2_content": "Seguimiento corto (2 líneas) en ${languageName}.",
               "email_3_subject": "${dilSub.s3}",
               "email_3_content": "Correo de despedida en ${languageName}."
            }
            `;
         } else {
            promptText = `
            Eres un experto redactor de correos B2B corporativos (Cold Emails). Tu tarea es adaptar la siguiente plantilla y condiciones estrictas para este prospecto específico.
            IMPORTANTE: NUNCA uses comodines como "[Your Company Name]". Representas a SURE Ecosystem (o la empresa que se te indique en la plantilla).
            
            MODELO EXACTO Y CONDICIONES (DEBES SEGUIR ESTO AL PIE DE LA LETRA):
            "${campaignGoal || 'Ofrecer los servicios de validación forense de SURE.'}"
            
            ${attachmentUrl ? `\nINSTRUCCIÓN CRÍTICA: Debes incluir el siguiente enlace al final del primer correo indicando que es nuestra Carta de Intención / Documento Oficial: ${attachmentUrl}\n` : ''}

            ADVERTENCIA: No inventes beneficios ni escribas por libre. Adáptate estrictamente a las condiciones, materiales, especificaciones y estilo del modelo proporcionado arriba.
            REGLA DE VARIABLES: REEMPLAZA OBLIGATORIAMENTE cualquier variable o marcador (ej. [contacto], [empresa], [your company]) que esté en el modelo con los datos reales del prospecto. NUNCA dejes corchetes literales [ ] en el correo final.
            REGLA DE DOMINIOS: ESTÁ ESTRICTAMENTE PROHIBIDO incluir extensiones de dominio (.com, .cn, .br, .net, .org, etc.) al escribir el nombre de la empresa, tanto en el Asunto como en el Cuerpo. Usa siempre el nombre limpio (ej. 'Corewise' en lugar de 'corewise.cn').
            
            Información del Prospecto:
            - Empresa: ${cleanEmpresaName}
            - Contacto: ${(!lead.nombre_contacto || lead.nombre_contacto.length <= 4 || /^(ltd|inc|co|llc)/i.test(lead.nombre_contacto.replace(/[^a-zA-Z]/g, ''))) ? 'VACÍO' : lead.nombre_contacto}
            - Sector: ${lead.sector}
            - Email/Dominio: ${lead.email}

            ${hasLeadLang ? `REGLA MAESTRA DE IDIOMA (OBLIGATORIA — ANULA CUALQUIER OTRA): El idioma de este prospecto ya está definido por el sistema. DEBES redactar TODA la secuencia de 3 correos (Asuntos y Cuerpos de Email 1, 2 y 3) EXCLUSIVAMENTE en ${languageName}. NO analices el dominio ni el país, y NO cambies de idioma bajo ninguna circunstancia. Excepción única: si el "MODELO EXACTO Y CONDICIONES" está redactado en LITUANO, respeta el lituano.` : `REGLAS ESTRICTAS DE IDIOMA:
            1. Analiza el idioma del "MODELO EXACTO Y CONDICIONES" proporcionado arriba por el usuario. Si el modelo/plantilla del usuario está escrito en LITUANO (LIETUVIŲ), se establece el lituano como idioma maestro absoluto. DEBES escribir toda la secuencia de 3 correos (Asuntos y Cuerpos de Email 1, 2 y 3) OBLIGATORIAMENTE en LITUANO formal, adaptándolo de manera natural para la clínica lituana.
            2. De lo contrario (si el modelo original está en inglés o español), analiza el dominio del correo y procedencia:
            3. Si el dominio termina en .br o la empresa es de Brasil -> Escribe obligatoria o alternativamente en PORTUGUÉS (traduce el modelo al portugués corporativo).
            4. Si la empresa es de España o Latinoamérica -> Escribe en ESPAÑOL.
            5. CRÍTICO: Para cualquier otro país (China, India, USA, Europa), o si NO TIENES 100% DE CERTEZA absoluta, usa el MODELO EN INGLÉS. No uses español si tienes dudas.`}

             Genera una SECUENCIA DE 3 CORREOS (Drip Campaign). Adapta y traduce el contenido al idioma seleccionado según las reglas anteriores.
             Devuelve ÚNICAMENTE un objeto JSON válido, sin formato markdown (\`\`\`), sin texto adicional.
            
            Estructura JSON estricta requerida:
            {
               "email_1_subject": "[Asunto B2B elegante y consultivo. PROHIBIDO usar palabras como 'Riesgo', 'Fraude', 'Pagos', 'Facturas', 'Vulnerabilidad' (o sus traducciones: Risk, Fraud, Payment, Invoice). El asunto DEBE enfocarse EXCLUSIVAMENTE en 'Sistemas de Comunicación' o 'Infraestructura Digital' (ej: 'Consulta sobre infraestructura de comunicaciones de [Empresa]' o 'Revisión de protocolos corporativos en [Empresa]')]",
               "email_1_content": "[Cuerpo del primer correo. REGLAS OBLIGATORIAS: 1. Empieza SIEMPRE con un saludo corporativo elegante (ej: 'Estimado/a [Nombre]' o 'Good morning [Name]'). Si el nombre está vacío, usa el nombre de la empresa limpio SIN el .com (ej: 'Hola equipo de ${cleanEmpresaName}' o 'Hello ${cleanEmpresaName} Team'). ESTÁ ESTRICTAMENTE PROHIBIDO INCLUIR EXTENSIONES COMO .com, .br, .net, etc. EN EL SALUDO. 2. PON UN DOBLE SALTO DE LÍNEA ('\\n\\n') inmediatamente después del saludo. 3. Usa '\\n\\n' para separar todos los párrafos y darle mucho respiro visual al texto.]",
               "email_2_subject": "Re: [Asunto del primer correo]",
               "email_2_content": "[Seguimiento corto de 3 líneas preguntando amablemente si pudieron leer el correo anterior.]",
               "email_3_subject": "Cerrando el expediente: [Asunto del primer correo]",
               "email_3_content": "[Correo de despedida profesional. Genera escasez. Diles que asumes que no es el momento y que cerrarás su expediente, pero que quedas a disposición.]"
            }
            `;
         }

          const schema: any = {
            type: 'OBJECT',
            properties: {
              email_1_subject: { type: 'STRING' },
              email_1_content: { type: 'STRING' },
              email_2_subject: { type: 'STRING' },
              email_2_content: { type: 'STRING' },
              email_3_subject: { type: 'STRING' },
              email_3_content: { type: 'STRING' }
            },
            required: [
              'email_1_subject',
              'email_1_content',
              'email_2_subject',
              'email_2_content',
              'email_3_subject',
              'email_3_content'
            ]
          };

          if (isImportDiligence) {
            schema.properties.translated_sector = { type: 'STRING' };
            schema.required.push('translated_sector');
          }

          const response = await ai.models.generateContent({
            model: 'gemini-3.5-flash',
            contents: [{ role: 'user', parts: [{ text: promptText }] }],
            config: {
              responseMimeType: "application/json",
              responseSchema: schema,
              maxOutputTokens: 8192
            }
          });

         let rawText = response.text || '{}';
         let parsedEmails: any = {};
         
         // Extracción robusta de JSON de bloques markdown
         const jsonMatch = rawText.match(/```json\s*([\s\S]*?)\s*```/) || rawText.match(/```\s*([\s\S]*?)\s*```/);
         if (jsonMatch) {
           rawText = jsonMatch[1];
         }

         // Buscamos específicamente el objeto { ... }
         const objStart = rawText.indexOf('{');
         const objEnd = rawText.lastIndexOf('}');
         if (objStart !== -1 && objEnd !== -1 && objEnd > objStart) {
           rawText = rawText.substring(objStart, objEnd + 1);
         }
         
         try {
             parsedEmails = JSON.parse(rawText.trim());
         } catch (e) {
             console.warn("Fallo al parsear JSON, usando respaldo.");
             const fallbackMap: Record<string, any> = {
                es: {
                    email_1_subject: "SURE: Oportunidad Estratégica",
                    email_1_content: rawText,
                    email_2_subject: "Re: SURE: Seguimiento",
                    email_2_content: "¿Pudo revisar mi correo anterior?",
                    email_3_subject: "Cerrando expediente",
                    email_3_content: "Asumo que no es el momento. Saludos."
                },
                en: {
                    email_1_subject: "SURE: Strategic Opportunity",
                    email_1_content: rawText,
                    email_2_subject: "Re: SURE: Follow-up",
                    email_2_content: "Were you able to review my previous email?",
                    email_3_subject: "Closing file",
                    email_3_content: "I assume it is not the right time. Best regards."
                },
                fr: {
                    email_1_subject: "SURE: Opportunité Stratégique",
                    email_1_content: rawText,
                    email_2_subject: "Re: SURE: Suivi",
                    email_2_content: "Avez-vous pu consulter mon e-mail précédent?",
                    email_3_subject: "Fermeture du dossier",
                    email_3_content: "J'en déduis que ce n'est pas le bon moment. Cordialement."
                },
                de: {
                    email_1_subject: "SURE: Strategische Gelegenheit",
                    email_1_content: rawText,
                    email_2_subject: "Re: SURE: Nachfassung",
                    email_2_content: "Konnten Sie meine vorherige E-Mail lesen?",
                    email_3_subject: "Schließen der Akte",
                    email_3_content: "Ich nehme an, es ist nicht der richtige Zeitpunkt. Mit freundlichen Grüßen."
                },
                pt: {
                    email_1_subject: "SURE: Oportunidade Estratégica",
                    email_1_content: rawText,
                    email_2_subject: "Re: SURE: Acompanhamento",
                    email_2_content: "Você pôde revisar meu e-mail anterior?",
                    email_3_subject: "Fechando processo",
                    email_3_content: "Assumo que não seja o momento. Atenciosamente."
                },
                zh: {
                    email_1_subject: "SURE: 战略合作机会",
                    email_1_content: rawText,
                    email_2_subject: "Re: SURE: 跟进",
                    email_2_content: "您有时间阅读我之前的邮件吗？",
                    email_3_subject: "关闭此项目",
                    email_3_content: "我想目前可能不是合适的时间。祝好。"
                },
                ru: {
                    email_1_subject: "SURE: Стратегическая возможность",
                    email_1_content: rawText,
                    email_2_subject: "Re: SURE: Напоминание",
                    email_2_content: "Удалось ли вам ознакомиться с моим предыдущим письмом?",
                    email_3_subject: "Закрытие дела",
                    email_3_content: "Полагаю, сейчас неподходящее время. С уважением."
                },
                ar: {
                    email_1_subject: "SURE: فرصة استراتيجية",
                    email_1_content: rawText,
                    email_2_subject: "Re: SURE: متابعة",
                    email_2_content: "هل تمكنت من مراجعة بريدي الإلكتروني السابق؟",
                    email_3_subject: "إغلاق الملف",
                    email_3_content: "أفترض أن الوقت ليس مناسباً الآن. مع أطيب التحيات."
                },
                hi: {
                    email_1_subject: "SURE: रणनीतिक अवसर",
                    email_1_content: rawText,
                    email_2_subject: "Re: SURE: अनुवर्ती",
                    email_2_content: "क्या आप मेरे पिछले ईमेल की समीक्षा करने में सक्षम थे?",
                    email_3_subject: "फाइल बंद करना",
                    email_3_content: "मुझे लगता है कि यह सही समय नहीं है। सादर।"
                },
                lt: {
                    email_1_subject: "SURE: Strateginė galimybė",
                    email_1_content: rawText,
                    email_2_subject: "Re: SURE: Tęsinys",
                    email_2_content: "Ar turėjote galimybę peržiūrėti mano ankstesnį laišką?",
                    email_3_subject: "Bylos uždarymas",
                    email_3_content: "Darau prielaidą, kad dabar netinkamas metas. Pagarbiai."
                }
             };
             parsedEmails = fallbackMap[languageCode] || fallbackMap.en;
         }
         
         if (isImportDiligence) {
            subject = parsedEmails.email_1_subject || "SURE: Cadena de Suministro";
            const ice_breaker = parsedEmails.email_1_content || "Le escribo por su volumen de importaciones.";
            htmlBody = generateImportDiligenceHtml({
                nombre_contacto: lead.nombre_contacto || 'Equipo Directivo',
                nombre_empresa: cleanEmpresaName,
                productos_importados: parsedEmails.translated_sector || lead.sector || 'bienes internacionales',
                ice_breaker: ice_breaker,
                language: languageCode as 'es'|'pt'|'en',
                isProcdi: isProcdiProject
            });
            emailContentText = htmlBody;
         } else {
            subject = parsedEmails.email_1_subject || "SURE: Oportunidad";
            let emailContentTextRaw = parsedEmails.email_1_content || "Cuerpo vacío.";
            // La rama Bid & Proposals pone su propia firma (en el idioma del lead) desde el prompt;
            // no se le añade la firma inglesa de sourcing aunque el Objetivo mencione "PROCDI".
            if (isProcdiProject && !isBidProposals && !isLiteralModel) {
               const signature = `\n\nBest regards,\n\nAntonio Baronas\nSourcing Integration Team | PROCDI\nPh: +37068941110\ne-mail: antonio@procdi.com\n\nCompany code: 307515454\nPartizanų g. 61-806, LT-49282\nKaunas, Lithuania`;
               if (!emailContentTextRaw.includes('antonio@procdi.com') && !emailContentTextRaw.includes('Antonio Baronas')) {
                  emailContentTextRaw = emailContentTextRaw + signature;
               }
            }
            emailContentText = emailContentTextRaw;
         }

         // Update Lead in Supabase to DRAFT state with all 3 emails
         const { error: dbError } = await supabaseAdmin
            .from('leads_campaign')
            .update({
               status: 'DRAFT',
               email_1_subject: subject,
               email_1_content: emailContentText,
               email_2_subject: parsedEmails.email_2_subject || "Seguimiento",
               email_2_content: parsedEmails.email_2_content || "Revisión pendiente.",
               email_3_subject: parsedEmails.email_3_subject || "Último aviso",
               email_3_content: parsedEmails.email_3_content || "Despedida.",
               drip_step: 0
            })
            .eq('id', lead.id);

         if (dbError) {
             throw new Error(`Error BD guardando borrador: ${dbError.message}`);
         }

         sentCount++;
      } catch (err: any) {
         console.error(`Error procesando lead ${lead.email}:`, err);
         fallos.push(err.message || String(err));
      }
    }));

    if (fallos.length > 0) {
       return NextResponse.json({ error: fallos.join(' | ') }, { status: 500 });
    }

    return NextResponse.json({ success: true, sentCount });
  } catch (error: any) {
    console.error("Batch Campaign Error:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
