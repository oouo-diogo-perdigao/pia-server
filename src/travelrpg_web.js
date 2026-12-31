import { authorizationPage } from './auth_page.js';

const escapeHtml = (value) => String(value ?? '').replace(/[&<>'"]/g, (character) => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  "'": '&#39;',
  '"': '&quot;',
})[character]);

const googleSignIn = (path) =>
  '<a href="' + path + '" class="google-signin"><img src="/google-signin.png" alt=""> Continuar com Google</a>';

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function redirect303(res, location) {
  res.writeHead(303, { Location: location });
  res.end();
}

function travelrpgHomeUrl() {
  const raw = process.env.PIA_TRAVELRPG_CALLBACK_URL?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.origin;
  } catch {
    return null;
  }
  return null;
}

function invalidRequestPage(res, returnUrl) {
  const candidate = typeof returnUrl === 'string' && /^https?:\/\//i.test(returnUrl)
    ? returnUrl
    : travelrpgHomeUrl();
  const backLink = candidate
    ? '<p><a href="' + escapeHtml(candidate) + '">Voltar ao TravelRPG</a></p>'
    : '';
  const content =
    '<p class="status-warning">Não foi possível concluir o vínculo. O pedido expirou ou é inválido. Volte ao TravelRPG e tente novamente.</p>' +
    backLink;
  return authorizationPage(res, 'Vincular conta ao TravelRPG', content, 'links');
}

function renderAuthorizeForm(account, request, target) {
  const proActive = Boolean(account.pro) && Boolean(account.server_processing);
  const hint = request.travelUserHint
    ? '<p>Conta TravelRPG: <strong>' + escapeHtml(request.travelUserHint) + '</strong></p>'
    : '';
  const warning = proActive
    ? ''
    : '<div class="status-warning" role="status">Sua conta PIA está no Plano Padrão. Você pode vincular agora, mas o processamento de gravações pelo TravelRPG exige o Plano Pro ativo.</div>';
  return (
    '<p>Conta PIA: <strong>' + escapeHtml(account.email) + '</strong></p>' +
    hint +
    '<p>O TravelRPG poderá verificar seu plano Pro e enviar gravações de voz para processamento nesta conta PIA.</p>' +
    warning +
    '<form method="post" action="' + target + '" class="pia-auth-actions">' +
    '<button type="submit" name="decision" value="approve">Autorizar vínculo</button> ' +
    '<button type="submit" name="decision" value="deny" class="secondary">Cancelar</button>' +
    '</form>' +
    '<p><a href="' + target + '/login">Usar outra conta Google</a></p>' +
    '<script src="/auth-form.js" defer></script>'
  );
}

/**
 * Trata GET/POST /integrations/travelrpg/authorize/:token(/login).
 */
export async function handleTravelrpgAuthorize(req, res, {
  token,
  login,
  origin,
  begin,
  identify,
  cookie,
  rawBody,
  linkRequest,
  approve,
  deny,
}) {
  const target = '/integrations/travelrpg/authorize/' + token;
  if (req.method === 'GET' && login) return begin(req, res, target);

  const account = await identify(cookie(req, '__Host-pia_session'), 'web');

  if (req.method === 'GET' && !login) {
    if (!account) {
      const content =
        '<p>Entre com a conta PIA que será vinculada ao TravelRPG.</p>' +
        googleSignIn(target + '/login');
      return authorizationPage(res, 'Entrar na PIA Server', content, 'aceite');
    }

    let request = null;
    try {
      request = await linkRequest(token);
    } catch {
      request = null;
    }
    if (!request || request.expired || request.used || request.status === 'expired') {
      return invalidRequestPage(res, request?.returnUrl);
    }
    return authorizationPage(
      res,
      'Vincular conta ao TravelRPG',
      renderAuthorizeForm(account, request, target),
      'aceite',
    );
  }

  if (req.method === 'POST' && !login) {
    if (req.headers.origin !== origin) {
      return json(res, 403, { error: 'Origem inválida.' });
    }
    if (!account) {
      return json(res, 403, { error: 'Entre na sua conta PIA e abra o link enviado pelo TravelRPG.' });
    }
    const formRaw = await rawBody(req, 4096);
    const params = new URLSearchParams(formRaw.toString('utf8'));
    const decision = params.get('decision');
    if (decision !== 'approve' && decision !== 'deny') {
      return json(res, 400, { error: 'Decisão inválida.' });
    }
    try {
      const result = decision === 'deny'
        ? await deny(token, account)
        : await approve(token, account);
      const location = typeof result === 'string' ? result : (result?.redirectUrl || result?.url);
      if (location) return redirect303(res, location);
      const message = decision === 'deny'
        ? '<p>Vínculo cancelado. Você pode fechar esta janela e voltar ao TravelRPG.</p>'
        : '<p>Conta vinculada ao TravelRPG. Você pode fechar esta janela e voltar ao TravelRPG.</p>';
      return authorizationPage(res, 'Vincular conta ao TravelRPG', message, 'links');
    } catch {
      return invalidRequestPage(res);
    }
  }

  return json(res, 405, { error: 'Método indisponível.' });
}
