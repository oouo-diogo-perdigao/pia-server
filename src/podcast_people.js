// Jogadores do podcast: nome real, usuários do Discord e ID para menções.
// Até a primeira gravação pela web, valem os dados do perfil enviado pelo desktop.

export async function migratePeople(db) {
  await db.query(`CREATE TABLE IF NOT EXISTS pia_server.podcast_people (
    account_id bigint PRIMARY KEY REFERENCES pia_server.accounts(id) ON DELETE CASCADE,
    people jsonb NOT NULL, revision integer NOT NULL DEFAULT 1,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`);
}

const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};

export function peopleFromConfig(config) {
  const people = new Map();
  const person = name => {
    if (!people.has(name)) people.set(name,{name,handles:[],discordId:''});
    return people.get(name);
  };
  for (const [handle,name] of Object.entries(object(config?.nomes_reais))) person(String(name)).handles.push(handle);
  for (const [name,id] of Object.entries(object(config?.discord_users))) person(name).discordId = String(id ?? '');
  return [...people.values()].sort((a,b) => a.name.localeCompare(b.name,'pt-BR'));
}

export function applyPeople(config,people) {
  const nomes_reais = {}, discord_users = {};
  for (const {name,handles,discordId} of people) {
    for (const handle of handles) nomes_reais[handle] = name;
    if (discordId) discord_users[name] = discordId;
  }
  return {...config,nomes_reais,discord_users};
}

const text = (value,max) => typeof value === 'string' && value.trim() && value.length <= max &&
  !/[\u0000-\u001f]/.test(value) ? value.trim() : null;

export function validatePeople(input) {
  if (!Array.isArray(input) || input.length > 200) throw new Error('Lista de jogadores inválida.');
  const names = new Set(), owners = new Map(), ids = new Map();
  return input.map(row => {
    const name = text(row?.name,120);
    if (!name) throw new Error('Informe o nome de cada jogador, com até 120 caracteres.');
    const key = name.toLowerCase();
    if (names.has(key)) throw new Error(name + ' aparece duas vezes. Junte os usuários na mesma linha.');
    names.add(key);
    if (!Array.isArray(row.handles) || row.handles.length > 20) throw new Error('Confira os usuários do Discord de ' + name + '.');
    const handles = [];
    for (const value of row.handles) {
      const handle = text(value,120);
      if (!handle || handle.includes(',')) throw new Error('Confira os usuários do Discord de ' + name + '.');
      const same = handle.toLowerCase();
      if (handles.includes(handle)) continue;
      // O worker diferencia maiúsculas. Variações do mesmo usuário ficam na mesma pessoa.
      if (owners.has(same) && owners.get(same) !== name) throw new Error('O usuário ' + handle + ' já está ligado a ' + owners.get(same) + '.');
      owners.set(same,name);
      handles.push(handle);
    }
    const discordId = typeof row.discordId === 'string' ? row.discordId.trim() : '';
    if (discordId && !/^\d{17,20}$/.test(discordId))
      throw new Error('O ID do Discord de ' + name + ' deve ter de 17 a 20 números. Deixe em branco para não mencionar.');
    if (discordId && ids.has(discordId)) throw new Error('O mesmo ID do Discord está em ' + ids.get(discordId) + ' e ' + name + '.');
    if (discordId) ids.set(discordId,name);
    if (!handles.length && !discordId) throw new Error('Informe um usuário ou o ID do Discord de ' + name + '.');
    return {name,handles,discordId};
  });
}

export async function savedPeople(db,id) {
  return (await db.query('SELECT people,revision FROM pia_server.podcast_people WHERE account_id=$1',[id])).rows[0];
}

export async function listPeople(db,id,profileConfig) {
  const saved = await savedPeople(db,id);
  return saved || {people:peopleFromConfig(await profileConfig()),revision:0};
}

export async function savePeople(db,id,data) {
  const people = validatePeople(data.people);
  if (!Number.isInteger(data.revision) || data.revision < 0) throw new Error('Reabra a lista de jogadores.');
  const {rows:[saved]} = data.revision === 0 ?
    await db.query(`INSERT INTO pia_server.podcast_people(account_id,people) VALUES($1,$2)
      ON CONFLICT DO NOTHING RETURNING people,revision`,[id,JSON.stringify(people)]) :
    await db.query(`UPDATE pia_server.podcast_people SET people=$2,revision=revision+1,updated_at=now()
      WHERE account_id=$1 AND revision=$3 RETURNING people,revision`,[id,JSON.stringify(people),data.revision]);
  if (!saved) throw new Error('A lista de jogadores mudou em outra janela. Reabra e tente novamente.');
  return saved;
}
