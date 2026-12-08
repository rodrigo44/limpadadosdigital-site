const nodemailer = require('nodemailer');

const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TEST_SITE_KEY = '1x00000000000000000000AA';
const TEST_SECRET_KEY = '1x0000000000000000000000000000000AA';
const MAX_BODY_BYTES = 8192;
const ALLOWED_PROBLEMAS = new Set([
  'fotos ou vídeos meus',
  'informações pessoais do Google',
  'meu CPF/CNPJ de sites de consulta',
  'meu nome das pesquisas do Google',
  'meu nome de publicações em diário oficial',
  'meu nome do Escavador',
  'meu nome do Jusbrasil',
  'meu nome do Jusbrasil e do Escavador',
  'meu nome e CPF dos sites de processo',
  'meus dados do Jusbrasil',
  'o processo de pensão ligado ao meu CPF',
  'os processos que aparecem no meu nome',
  'outra coisa',
  'um processo criminal no Jusbrasil',
  'um processo de pensão alimentícia',
  'um processo de pensão alimentícia no Jusbrasil',
  'um processo do Escavador',
  'um processo do Jusbrasil',
  'um processo judicial do meu nome',
  'um processo trabalhista',
  'um processo trabalhista do Google',
  'um processo trabalhista no Jusbrasil',
  'um resultado do Google'
]);

function sendJson(res, status, body) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).json(body);
}

function esc(value) {
  return String(value || '').replace(/[<>&"']/g, function (char) {
    return {
      '<': '&lt;',
      '>': '&gt;',
      '&': '&amp;',
      '"': '&quot;',
      "'": '&#39;'
    }[char];
  });
}

function parseBody(req) {
  const contentLength = Number(req.headers['content-length'] || 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return { error: 'too_large' };
  }

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch (_) {
      return { error: 'invalid_json' };
    }
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'invalid_json' };
  }
  return { body: body };
}

async function verifyTurnstile(token) {
  const siteKey = process.env.TURNSTILE_SITE_KEY;
  const secretKey = process.env.TURNSTILE_SECRET_KEY;
  if (!siteKey || !secretKey) return { configured: false };
  if (siteKey === TEST_SITE_KEY || secretKey === TEST_SECRET_KEY) {
    if (process.env.VERCEL_ENV === 'production' || siteKey !== TEST_SITE_KEY || secretKey !== TEST_SECRET_KEY) {
      return { ok: false };
    }
  }

  let response;
  try {
    response = await fetch(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: secretKey, response: token }),
      signal: AbortSignal.timeout(5000)
    });
  } catch (_) {
    return { unavailable: true };
  }

  if (!response.ok) return { unavailable: true };

  let result;
  try {
    result = await response.json();
  } catch (_) {
    return { unavailable: true };
  }

  if (!result || result.success !== true) return { ok: false };

  const isTestKeys = siteKey === TEST_SITE_KEY && secretKey === TEST_SECRET_KEY;
  if (isTestKeys && process.env.VERCEL_ENV !== 'production') {
    return { ok: true };
  }

  const allowedHostnames = String(process.env.TURNSTILE_HOSTNAMES || '')
    .split(',')
    .map(function (hostname) { return hostname.trim().toLowerCase(); })
    .filter(Boolean);
  const hostname = String(result.hostname || '').toLowerCase();
  if (!allowedHostnames.length || !allowedHostnames.includes(hostname)) return { ok: false };
  if (result.action !== 'lead') return { ok: false };

  return { ok: true };
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
  }

  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (!/^application\/json(?:\s*;|$)/.test(contentType)) {
    return sendJson(res, 415, { ok: false, error: 'unsupported_media_type' });
  }

  const parsed = parseBody(req);
  if (parsed.error === 'too_large') {
    return sendJson(res, 413, { ok: false, error: 'payload_too_large' });
  }
  if (parsed.error) {
    return sendJson(res, 400, { ok: false, error: 'invalid_json' });
  }

  const body = parsed.body;
  const honeypot = String(body.website || '').trim();
  if (honeypot) {
    return sendJson(res, 200, { ok: true });
  }

  const nome = typeof body.nome === 'string' ? body.nome.trim() : '';
  const tel = typeof body.tel === 'string' ? body.tel.trim() : '';
  const problema = typeof body.problema === 'string' ? body.problema.trim() : '';
  const pagina = typeof body.pagina === 'string' ? body.pagina.trim() : '';
  const token = typeof body.turnstileToken === 'string' ? body.turnstileToken.trim() : '';

  if (nome.length < 2 || nome.length > 100 || /[\u0000-\u001f\u007f]/.test(nome)) {
    return sendJson(res, 400, { ok: false, error: 'dados_invalidos' });
  }
  const digits = tel.replace(/\D/g, '');
  if (tel.length > 40 || !/^[+()\d .-]+$/.test(tel) || digits.length < 10 || digits.length > 15) {
    return sendJson(res, 400, { ok: false, error: 'dados_invalidos' });
  }
  if (!ALLOWED_PROBLEMAS.has(problema)) {
    return sendJson(res, 400, { ok: false, error: 'dados_invalidos' });
  }
  if (pagina.length > 200 || !/^\/(?:blog\/[a-z0-9-]+)?$/.test(pagina)) {
    return sendJson(res, 400, { ok: false, error: 'dados_invalidos' });
  }
  if (!token || token.length > 2048) {
    return sendJson(res, 403, { ok: false, error: 'verificacao_necessaria' });
  }

  const verification = await verifyTurnstile(token);
  if (verification.configured === false) {
    console.error('lead: Turnstile sem configuração');
    return sendJson(res, 503, { ok: false, error: 'verificacao_indisponivel' });
  }
  if (verification.unavailable) {
    console.error('lead: falha ao validar Turnstile');
    return sendJson(res, 503, { ok: false, error: 'verificacao_indisponivel' });
  }
  if (!verification.ok) {
    return sendJson(res, 403, { ok: false, error: 'verificacao_recusada' });
  }

  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD;
  const to = process.env.LEAD_TO || user;

  if (process.env.VERCEL_ENV !== 'production' && process.env.LEAD_PREVIEW_MODE === 'true') {
    return sendJson(res, 200, { ok: true, preview: true });
  }

  if (!user || !pass || !to) {
    console.error('lead: configuração de e-mail ausente');
    return sendJson(res, 500, { ok: false, error: 'config' });
  }

  try {
    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: user, pass: pass }
    });

    await transporter.sendMail({
      from: '"Site LDD" <' + user + '>',
      to: to,
      replyTo: user,
      subject: 'Novo lead do site',
      text:
        'Novo lead pelo formulario do site.\n\n' +
        'Nome: ' + nome + '\n' +
        'WhatsApp: ' + tel + '\n' +
        'Quer remover: ' + problema + '\n' +
        'Pagina: ' + pagina + '\n',
      html:
        '<h2>Novo lead do site</h2>' +
        '<p><strong>Nome:</strong> ' + esc(nome) + '</p>' +
        '<p><strong>WhatsApp:</strong> ' + esc(tel) + '</p>' +
        '<p><strong>Quer remover:</strong> ' + esc(problema) + '</p>' +
        '<p><strong>Pagina:</strong> ' + esc(pagina) + '</p>'
    });

    return sendJson(res, 200, { ok: true });
  } catch (error) {
    console.error('lead: falha ao enviar', error && error.message);
    return sendJson(res, 500, { ok: false, error: 'send_failed' });
  }
};
