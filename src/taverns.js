// Anúncio de episódios nos canais da Tav.gg escolhidos nas configurações do podcast.
import { parseTavernsDestination, runtime } from './connectors.js';

const api = 'https://api.tav.gg/api/v1';
const hints = { 401: 'Confira o token do bot.', 403: 'Confira se o bot está instalado e tem permissão no canal.',
  404: 'Confira se o bot ainda tem acesso à taverna e ao canal.', 429: 'Aguarde antes de tentar novamente.' };

async function request(token, path, content) {
  if (!token) throw new Error('Salve o token do bot em Conectores → Taverns.');
  const response = await fetch(api + path, { redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { Authorization: 'Bot ' + token, ...(content && { 'Content-Type': 'application/json' }) },
    ...(content && { method: 'POST', body: JSON.stringify({ content }) }) });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw new Error('A Tav.gg respondeu HTTP ' + response.status + '. ' + (detail.error === 'AGE_VERIFICATION_REQUIRED' ?
      'O canal exige verificação de idade.' : hints[response.status] || ''));
  }
  return response.json();
}

export async function tavernsChannels(account) {
  const token = (await runtime(account, 'taverns')).settings.TAVERNS_BOT_TOKEN;
  if (!token) return { configured: false, channels: [] };
  const channels = [];
  for (const tavern of await request(token, '/bots/@me/taverns')) {
    const data = await request(token, '/taverns/' + encodeURIComponent(tavern.id) + '/channels');
    const list = Array.isArray(data) ? data : data.channels;
    if (!Array.isArray(list)) throw new Error('A Tav.gg retornou uma lista de canais em formato inesperado.');
    for (const channel of list) {
      if (!['TEXT', 'ANNOUNCEMENT'].includes(channel.type) || channel.isArchived) continue;
      channels.push({ value: parseTavernsDestination(tavern.id + '/' + channel.id).destination, label: tavern.name + ' / #' + channel.name });
    }
  }
  return { configured: true, channels: channels.sort((a, b) => a.label.localeCompare(b.label, 'pt-BR')) };
}

export async function sendTaverns(account, destination, content) {
  const { tavernId, channelId } = parseTavernsDestination(destination);
  const token = (await runtime(account, 'taverns')).settings.TAVERNS_BOT_TOKEN;
  const result = await request(token, '/taverns/' + tavernId + '/channels/' + channelId + '/messages', content);
  if (!result.id || ['FILTERED', 'DELETED'].includes(result.status)) throw new Error('A Tav.gg não confirmou a mensagem.');
}

// As menções do Discord não fazem sentido na Tav.gg.
const withoutMentions = parts => parts.map(part => part.replace(/<@!?\d+>/g, '').replace(/[ \t]+$/gm, '').trim()).filter(Boolean);

// Entrega nos dois serviços. O que já saiu é retirado da pendência, para uma nova tentativa não repetir mensagens.
export async function deliverAnnouncement(announcement, { channels, discord, taverns, save }) {
  if (!announcement?.parts?.length && !announcement?.taverns?.length) throw new Error('Anúncio indisponível');
  let pending = announcement;
  const update = fields => save(pending = { ...pending, ...fields });
  const failed = [];
  if (!pending.taverns) {
    const parts = withoutMentions(pending.parts);
    const list = await channels();
    if (list.length) update({ taverns: list.map(destination => ({ destination, parts })) });
  }
  try {
    while (pending.parts.length) {
      await discord(pending.parts[0], pending.mentions);
      update({ parts: pending.parts.slice(1) });
    }
  } catch { failed.push('Discord'); }
  const remaining = [];
  for (const [index, item] of (pending.taverns || []).entries()) {
    let { parts } = item;
    try {
      while (parts.length) {
        await taverns(item.destination, parts[0]);
        parts = parts.slice(1);
        update({ taverns: [...remaining, { ...item, parts }, ...pending.taverns.slice(remaining.length + 1)] });
      }
    } catch {
      remaining.push({ ...item, parts });
      if (!failed.includes('Tav.gg')) failed.push('Tav.gg');
      continue;
    }
    update({ taverns: [...remaining, ...pending.taverns.slice(remaining.length + 1)] });
  }
  if (failed.length) throw Object.assign(new Error('Anúncio não confirmado'), { services: failed });
}
